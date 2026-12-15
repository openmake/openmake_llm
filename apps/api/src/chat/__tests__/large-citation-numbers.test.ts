/**
 * 번호가 큰 인용 — 한 턴의 출처가 60건을 넘을 때 저장·전송하는 sources 배열이 잘리지 않는지.
 *
 * 배경(2026-12-05 운영 v1.162.6): "오늘 한국 주요 뉴스 3가지를 출처와 함께" → 사전 검색 10건 뒤로 web_search 가 호출마다
 * 최대 30건씩 번호를 이어 받아 114번까지 갔다. 저장 상한이 60 이라 [출처 69]·[출처 85]·[출처 92]·[출처 114] 의 출처가
 * 배열에서 빠져 웹 칩(`sources[n - 1]`)이 되지 않았고, 답변 끝 **출처** 목록(서버 번호표는 자르지 않는다)에만 실렸다.
 */
const performWebSearch = jest.fn();
jest.mock('../../tools/web-search/search-orchestrator', () => ({ performWebSearch: (...args: unknown[]) => performWebSearch(...args) }));

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getToolRuntime } from '../../runtime-ports/tool-runtime';
import { createTurnSourceEmitter } from '../../sockets/ws-chat-sources';
import { clearMessageSources, takeMessageSources } from '../message-sources';
import { appendDeterministicBlocks } from '../../services/chat-service/external-deterministic-append';
import { citedClaims } from '../../services/decision/grounding-gate';
import {
    LOOP_DETECTION, MESSAGE_SOURCES_LIMITS, READ_PAGE_SOURCE_TOOLS, TURN_SOURCES_MAX, WEB_SEARCH_INJECTION,
} from '../../config/runtime-limits';
import { WEB_SEARCH_TOOL_LIMITS } from '../../config/addon-tool-limits';
import { ORCHESTRATOR } from '../../config/capabilities';
import type { ChatMessageRequest } from '../../services/chat-service-types';
import type { StreamFromExternalContext } from '../../services/chat-service/external-provider';
import type { SearchSourceRef } from '../../tools/web-search/types';

/** 라이브에서 본 본문 — 인용 6개, 끝 목록 순서도 이 순서(85·92·56·69·48·114) */
const LIVE_BODY = '첫째 소식 [출처 85] [출처 92]. 둘째 소식 [출처 56] [출처 69]. 셋째 소식 [출처 48] [출처 114].';
const LIVE_CITED = [85, 92, 56, 69, 48, 114];

const preSource = (n: number): SearchSourceRef => ({ n, title: `사전 ${n}`, url: `https://pre.example/${n}`, snippet: '요약' });
const hit = (call: number, i: number) => ({ title: `검색${call}-${i}`, url: `https://news${call}.example/${i}`, snippet: '요약', source: `news${call}.example` });

describe('번호가 큰 인용 — 턴 출처 상한', () => {
    it('상한은 번호를 매기는 자리의 설정값에서 끌어낸다(사전 주입 + 오케스트레이터 + 도구 루프)', () => {
        const pre = WEB_SEARCH_INJECTION.MAX_RESULTS > 0
            ? Math.min(WEB_SEARCH_INJECTION.MAX_RESULTS, WEB_SEARCH_INJECTION.COLLECT_MAX_RESULTS)
            : WEB_SEARCH_INJECTION.COLLECT_MAX_RESULTS;
        expect(TURN_SOURCES_MAX).toBe(pre
            + ORCHESTRATOR.MAX_TASKS * ORCHESTRATOR.WEB_SEARCH_MAX_RESULTS
            + LOOP_DETECTION.SAME_TOOL_BREAK_AT * WEB_SEARCH_TOOL_LIMITS.MAX_RESULTS
            + LOOP_DETECTION.PAGE_READ_BREAK_AT * READ_PAGE_SOURCE_TOOLS);
        expect(MESSAGE_SOURCES_LIMITS.MAX_SOURCES).toBe(TURN_SOURCES_MAX);
        // 기본 설정에서 라이브 턴(114번)이 들어간다
        expect(TURN_SOURCES_MAX).toBeGreaterThanOrEqual(Math.max(...LIVE_CITED));
    });

    it('읽은 페이지를 출처로 등록하는 도구 수(READ_PAGE_SOURCE_TOOLS)는 registerPageSource 호출 자리 수와 같다', () => {
        const root = join(__dirname, '..', '..');
        const callers: string[] = [];
        const walk = (dir: string) => {
            for (const name of readdirSync(dir)) {
                const p = join(dir, name);
                if (statSync(p).isDirectory()) { if (name !== '__tests__') walk(p); continue; }
                if (!/\.ts$/.test(name) || /\.test\.ts$/.test(name)) continue;
                const text = readFileSync(p, 'utf8');
                callers.push(...[...text.matchAll(/(?<!function )\bregisterPageSource\(/g)].map(() => p));
            }
        };
        walk(root);
        expect(callers).toHaveLength(READ_PAGE_SOURCE_TOOLS);
    });
});

describe('번호가 큰 인용 — 라이브 모양(사전 10건 + web_search 30·30·30·14건 = 114건)', () => {
    beforeEach(() => {
        clearMessageSources();
        performWebSearch.mockReset();
        for (const [call, count] of [[1, 30], [2, 30], [3, 30], [4, 14]] as const) {
            performWebSearch.mockResolvedValueOnce(Array.from({ length: count }, (_, i) => hit(call, i + 1)));
        }
    });

    let turnNo = 0;
    /** 실제 web_search 도구(런타임 경유)를 같은 턴 문맥으로 네 번 부르고, 그 출처를 턴 발행기에 넣는다(턴마다 사용자를 바꿔 검색 메모를 비켜 간다) */
    async function runLiveTurn(out: jest.Mock): Promise<SearchSourceRef[][]> {
        const turnStart = Array.from({ length: 10 }, (_, i) => preSource(i + 1));
        const emit = createTurnSourceEmitter(out, 'live-1', turnStart);
        const context = { userId: `live-${++turnNo}`, role: 'user' as const, sourceNumberBase: turnStart.length };
        const toolSources: SearchSourceRef[][] = [];
        for (const q of ['한국 주요 뉴스', '오늘 경제 뉴스', '오늘 사회 뉴스', '오늘 정치 뉴스']) {
            const r = await getToolRuntime().executeTool('web_search', { query: q }, context);
            toolSources.push(r.sources ?? []);
            emit(r.sources);
        }
        return toolSources;
    }

    it('전송(search_sources)·저장 배열은 114건 전부, 1부터 빈틈없는 번호 — 웹 sources[n - 1] 이 맞는 출처를 가리킨다', async () => {
        const out = jest.fn();
        await runLiveTurn(out);

        const sent = (out.mock.calls.at(-1)?.[0] as { sources: SearchSourceRef[] }).sources;
        const saved = takeMessageSources('live-1')!;
        for (const list of [sent, saved]) {
            expect(list).toHaveLength(114);
            expect(list.map((s) => s.n)).toEqual(Array.from({ length: 114 }, (_, i) => i + 1));
            expect(list[48 - 1].url).toBe('https://news2.example/8');
            expect(list[85 - 1].url).toBe('https://news3.example/15');
            expect(list[114 - 1]).toEqual(expect.objectContaining({ n: 114, url: 'https://news4.example/14' }));
        }
        // 호출마다 지금까지의 누적 목록을 다시 보낸다(계약 그대로): 10 → 40 → 70 → 100 → 114
        expect(out.mock.calls.map(([p]) => (p as { sources: unknown[] }).sources.length)).toEqual([10, 40, 70, 100, 114]);
    });

    it('답변 끝 출처 목록은 인용 6개를 그 번호 그대로 싣고, 본문 마커를 지우지 않는다', async () => {
        const toolSources = await runLiveTurn(jest.fn());
        const preContext = Array.from({ length: 10 }, (_, i) => `[출처 ${i + 1}] 사전 ${i + 1}\n   URL: https://pre.example/${i + 1}\n   내용: 요약`).join('\n\n');
        const final = appendDeterministicBlocks({
            finalContent: LIVE_BODY,
            onToken: () => undefined,
            generatedMediaMarkdowns: [],
            integrationBlocks: {},
            toolSources,
            req: { message: 'm', userId: '3', webSearchContext: preContext, userLanguagePreference: 'ko' } as unknown as ChatMessageRequest,
            ctx: {} as StreamFromExternalContext,
        });
        expect(final.startsWith(LIVE_BODY)).toBe(true);
        const listed = [...(final.split('**출처**')[1] ?? '').matchAll(/^- \*\*(\d+)\.\*\* \[/gm)].map((m) => Number(m[1]));
        expect(listed).toEqual(LIVE_CITED);
    });

    it('근거 게이트도 세 자리 번호를 인용으로 읽는다 — 라벨 없는 [N] 은 3자리까지라(네 자리 연도 [2026] 은 문장에 남긴다) 턴 번호 상한이 세 자리 안이어야 한다', () => {
        const claims = citedClaims('셋째 소식은 정부 발표로 확인됐다 [출처 114]. 같은 날 다른 매체도 전했다 [114].');
        expect(claims.map((c) => c.ns)).toEqual([[114], [114]]);
        expect(String(TURN_SOURCES_MAX).length).toBeLessThanOrEqual(3);
    });
});
