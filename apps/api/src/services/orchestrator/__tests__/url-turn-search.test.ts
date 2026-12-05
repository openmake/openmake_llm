/**
 * 사용자가 읽을 주소를 준 턴의 검색 작업(withoutAddressSearches) — 주소를 검색어 낱말로 넘기지 않는다.
 *
 * 배경(2026-12-05 운영 v1.162.9, 오케스트라가 운영 로그로 확인): "<포럼 글 주소> 이 글을 읽고 핵심을 세 줄로 요약해줘" 에
 * Planner(local qwen3.8-flash-next)가 `multi` 계획을 세우고 `web.search` 검색어로 **주소 문자열 자체**를 적었다 — `[WebSearch] 쿼리:
 * https://forum.cosmos.network/t/proposal-draft-…/` → Daum 웹문서가 슬러그를 낱말로 풀어 bipm·icann·iso·arxiv 10건을 냈고 8건이
 * 턴 출처 1~8 로 등록됐다. 같은 계획이 로컬 Planner 로 재현된다(2회 중 2회). #2268 은 사전 주입 검색만 건너뛰게 했다.
 */
jest.mock('../planner', () => ({ planRequest: jest.fn() }));
jest.mock('../media-gate', () => ({
    runMediaGateShadow: async () => undefined,
    runSearchGateShadow: async () => undefined,
    shouldSkipPlanner: () => false,
    gatesWithin: async () => [undefined, undefined],
}));
jest.mock('../../../config/capabilities', () => ({
    ...jest.requireActual('../../../config/capabilities'),
    ORCHESTRATOR: { ...jest.requireActual('../../../config/capabilities').ORCHESTRATOR, SHADOW_ENABLED: false },
}));
jest.mock('../preflight', () => ({
    preflightPlan: jest.fn(async () => ({ targets: new Map(), handles: new Map(), rejected: new Map(), reservations: { user: null, serverKeys: new Map() } })),
}));
jest.mock('../executor', () => ({ executePlan: jest.fn() }));

import { planRequest } from '../planner';
import { executePlan } from '../executor';
import { runOrchestrator, withoutAddressSearches } from '../orchestrate';
import { validatePlan, type ValidatedPlan } from '../plan-schema';

const POST = 'https://forum.cosmos.network/t/proposal-draft-update-the-blocks-per-year-parameter-tokenomics-workstream-1-of-4/';
const ASK_A = `${POST} 이 글을 읽고 핵심을 세 줄로 요약해줘.`;
const ASK_B = 'https://forum.cosmos.network 과 https://x.com/cosmoshub 를 조사해서 최근 1개월 동안 가장 많이 이야기 되는 주제를 찾아서 요약 정리해서 보고해.';
const PLANNABLE = new Set(['web.search', 'text.reason', 'text.code', 'image.generate']);

type RawTask = { id: string; capability: string; input?: Record<string, unknown>; depends_on?: string[] };
function plan(tasks: RawTask[], complexity: 'simple' | 'multi' = 'multi'): ValidatedPlan {
    const v = validatePlan({ complexity, tasks }, new Set(), PLANNABLE);
    if (!v.ok) throw new Error(v.reason);
    return v.plan;
}
const search = (id: string, instruction: string): RawTask => ({ id, capability: 'web.search', input: { instruction } });
const brief = (p: ValidatedPlan) => ({ complexity: p.complexity, tasks: p.tasks.map((t) => [t.capability, t.instruction]) });

describe('withoutAddressSearches — 주소를 준 턴의 검색 작업', () => {
    it('운영 회귀(질문 A): 검색어가 주소뿐인 작업을 빼고 계획을 simple 로 — 종전 채팅 경로가 주소를 읽는다', () => {
        const out = withoutAddressSearches(plan([search('t1', POST)]), ASK_A);
        expect(out.complexity).toBe('simple');
        expect(out.tasks).toHaveLength(1);
        expect(out.tasks[0].capability).toBe('text.reason');
        expect(out.tasks.some((t) => t.capability === 'web.search')).toBe(false);
    });

    it('주소와 지시 문구뿐인 검색어("… 요약해서 정리해서")도 검색할 말이 없다 — 뺀다', () => {
        const out = withoutAddressSearches(plan([search('t1', `${POST} 요약해서 정리해서`)]), ASK_A);
        expect(brief(out)).toEqual({ complexity: 'simple', tasks: [['text.reason', ASK_A]] });
    });

    it('검색어가 빈 작업은 실행기가 사용자 메시지(주소를 읽어 달라는 요청)로 검색한다 — 주소를 준 턴에서는 뺀다', () => {
        const out = withoutAddressSearches(plan([{ id: 't1', capability: 'web.search', input: {} }]), ASK_A);
        expect(out.complexity).toBe('simple');
    });

    it('운영 질문 B 의 site: 범위 검색은 그대로 — 검색어에 주소가 없다(범위 밖 결과는 search-orchestrator 가 거른다)', () => {
        const p = plan([search('t1', 'site:forum.cosmos.network LT1629'), search('t2', 'site:x.com cosmoshub LT1629')]);
        const out = withoutAddressSearches(p, `LT1629 ${ASK_B}`);
        expect(out).toBe(p);
        expect(brief(withoutAddressSearches(plan([search('t1', 'site:forum.cosmos.network recent discussions last month')]), ASK_B)).tasks)
            .toEqual([['web.search', 'site:forum.cosmos.network recent discussions last month']]);
    });

    it('site: 의 피연산자로 쓴 주소는 범위라 남긴다', () => {
        const p = plan([search('t1', 'site:https://forum.cosmos.network recent topics')]);
        expect(withoutAddressSearches(p, ASK_B)).toBe(p);
    });

    it('주소와 주제어가 함께 든 검색어는 주소만 빼고 주제어로 검색한다', () => {
        const out = withoutAddressSearches(plan([search('t1', `${POST} Cosmos Hub blocks_per_year proposal`)]), ASK_A);
        expect(brief(out)).toEqual({ complexity: 'multi', tasks: [['web.search', 'Cosmos Hub blocks_per_year proposal']] });
    });

    it('사용자가 "다른 자료도 찾아봐" 처럼 검색을 시켜 Planner 가 주제어를 적은 작업은 그대로 검색한다', () => {
        const ask = `${POST} 이 글 말고 blocks_per_year 변경에 대한 다른 자료도 웹에서 찾아봐.`;
        const p = plan([search('t1', 'blocks_per_year 변경 Cosmos Hub 토크노믹스')]);
        expect(withoutAddressSearches(p, ask)).toBe(p);
    });

    it('주소가 없는 메시지의 계획은 그대로다 — 검색어에 주소가 있어도(이전 대화의 주소 등)', () => {
        const p = plan([search('t1', `${POST}`)]);
        expect(withoutAddressSearches(p, '아까 그 글 다시 정리해줘')).toBe(p);
        const q = plan([search('t1', '오늘 한국 주요 뉴스')]);
        expect(withoutAddressSearches(q, '오늘 한국 주요 뉴스 3가지를 출처와 함께 짧게 알려줘')).toBe(q);
    });

    it('검색 작업만 빼고 다른 작업은 남긴다 — 뺀 작업을 가리키던 참조는 지운다', () => {
        const p = plan([
            search('t1', POST),
            { id: 't2', capability: 'image.generate', input: { instruction: 'a cute cat', refs: ['t1'] }, depends_on: ['t1'] },
        ]);
        const out = withoutAddressSearches(p, `${POST} 이 글 분위기로 고양이 그림 그려줘`);
        expect(out.complexity).toBe('multi');
        expect(out.tasks.map((t) => [t.id, t.capability, t.refs, t.dependsOn])).toEqual([['t2', 'image.generate', [], []]]);
        expect(out.levels.map((l) => l.map((t) => t.id))).toEqual([['t2']]);
    });

    it('뺀 검색만 참조하던 텍스트 작업 하나가 남으면 simple — 종전 채팅 경로로', () => {
        const p = plan([
            search('t1', POST),
            { id: 't2', capability: 'text.code', input: { instruction: '요약 스크립트 작성', refs: ['t1'] } },
        ]);
        expect(withoutAddressSearches(p, ASK_A).complexity).toBe('simple');
    });
});

describe('runOrchestrator — 주소를 준 턴에서 검색 작업 미실행', () => {
    beforeEach(() => {
        jest.mocked(executePlan).mockReset().mockImplementation(async (p: ValidatedPlan) => ({
            results: p.tasks.map((t) => ({ taskId: t.id, capability: t.capability, ok: true, status: 'completed' as const, text: `검색어: ${t.instruction}`, media: [], ms: 1 })),
            ok: p.tasks.length, failed: 0, skipped: 0, pending: 0, ms: 1, cancelled: false,
        }) as never);
    });
    const planned = (p: ValidatedPlan) => jest.mocked(planRequest).mockResolvedValue({ plan: p, registryRevision: 0, schemaHash: '', attempts: 1, ms: 1, model: 'local-llm:test' });

    it('질문 A: Planner 가 주소를 검색어로 적은 계획 → simple, 검색 작업을 실행하지 않는다', async () => {
        planned(plan([search('t1', POST)]));
        const r = await runOrchestrator({ req: { message: ASK_A }, lang: 'ko' });
        expect(r.mode).toBe('simple');
        expect(executePlan).not.toHaveBeenCalled();
        expect(r.sources).toBeUndefined();
    });

    it('주소 판정은 사용자 원문으로 — 스킬이 펼친 글(req.message)에만 주소가 있으면 그대로 실행한다', async () => {
        planned(plan([search('t1', `${POST} cosmos`)]));
        await runOrchestrator({ req: { message: `스킬 안내 ${POST}`, originalMessage: '/요약 cosmos' } as never, lang: 'ko' });
        expect(jest.mocked(executePlan).mock.calls[0][0].tasks.map((t) => t.instruction)).toEqual([`${POST} cosmos`]);
    });

    it('대조: 주소 없는 질문의 검색 계획은 그대로 실행한다', async () => {
        planned(plan([search('t1', '오늘 한국 주요 뉴스')]));
        const r = await runOrchestrator({ req: { message: '오늘 한국 주요 뉴스 3가지를 출처와 함께 짧게 알려줘' }, lang: 'ko' });
        expect(r.mode).toBe('executed');
        expect(jest.mocked(executePlan).mock.calls[0][0].tasks.map((t) => t.instruction)).toEqual(['오늘 한국 주요 뉴스']);
    });

    it('질문 B: site: 범위 검색 계획은 그대로 실행한다', async () => {
        planned(plan([search('t1', 'site:forum.cosmos.network recent discussions last month')]));
        const r = await runOrchestrator({ req: { message: ASK_B }, lang: 'ko' });
        expect(r.mode).toBe('executed');
        expect(jest.mocked(executePlan).mock.calls[0][0].tasks.map((t) => t.instruction)).toEqual(['site:forum.cosmos.network recent discussions last month']);
    });
});
