/**
 * 아티팩트 저장 경로의 인용 풀기 — 2026-12-05 운영 v1.162.9 라이브(보고서 아티팩트 안의 `[출처 1]`·`[출처 9]`).
 * 모델 응답(`<artifact kind="markdown">` 블록) → 저장(persistResponseArtifacts) → WS 재전송(replayFallbackArtifacts) 순서로,
 * 같은 턴의 출처(search_sources 로 보낸 것)가 있으면 저장본과 화면 본문이 링크로 바뀌는지 본다.
 */
const mockInsert = jest.fn();

jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() }),
}));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../data/repositories/artifact-repository', () => {
    class ArtifactSizeError extends Error {}
    return {
        ArtifactSizeError,
        ArtifactRepository: jest.fn().mockImplementation(() => ({
            insertArtifact: mockInsert,
            listVersionsByArtifactId: async () => [{ version: 1 }],
        })),
    };
});

import { persistResponseArtifacts } from '../request-artifacts';
import { clearMessageSources, recordMessageSources, takeMessageSources } from '../message-sources';
import { replayFallbackArtifacts } from '../../sockets/ws-chat-artifacts';
import type { ChatUserContext } from '../request-handler-types';

const SOURCES = [
    { n: 1, title: 'Cosmos Hub Forum', url: 'https://forum.cosmos.network/', snippet: '', source: 'naver.com' },
    ...Array.from({ length: 7 }, (_, i) => ({ n: i + 2, title: `결과 ${i + 2}`, url: `https://r.example/${i + 2}`, snippet: '' })),
    { n: 9, title: 'x.com 관련 도움말 | X 고객센터', url: 'https://help.x.com/ko/using-x/x-issues', snippet: '', source: 'naver.com' },
    ...Array.from({ length: 5 }, (_, i) => ({ n: i + 10, title: `결과 ${i + 10}`, url: `https://r.example/${i + 10}`, snippet: '' })),
];
const BODY = [
    '# Cosmos Hub 커뮤니티 토론 동향 보고',
    '## 4. LT1629 조사 결과',
    '- forum.cosmos.network 대상 검색: 관련 게시물 없음 [출처 1]',
    '- x.com/cosmoshub 대상 검색: 관련 게시물 없음(도움말 페이지 외 무관 결과) [출처 9]',
].join('\n');
const RESPONSE = `보고서를 아티팩트로 정리했습니다 [출처 1].\n\n<artifact id="cosmos-report" kind="markdown" title="Cosmos Hub 커뮤니티 토론 동향 보고">\n${BODY}\n</artifact>`;
const CODE_RESPONSE = '예시입니다.\n\n<artifact id="arr" kind="code" title="arr" lang="javascript">\nconst arr = [1, 2];\nconsole.log(arr[1]); // [출처 1]\n</artifact>';
const user = { authenticatedUserId: 'u1' } as unknown as ChatUserContext;

beforeEach(() => {
    clearMessageSources();
    mockInsert.mockReset();
    mockInsert.mockImplementation(async (input: { artifactId: string; kind: string; title: string; language: string | null; content: string }) => ({
        artifact_id: input.artifactId, kind: input.kind, title: input.title, language: input.language ?? null, version: 1, content: input.content,
    }));
});

describe('persistResponseArtifacts — 같은 턴의 출처로 인용을 푼다', () => {
    it('라이브 모양(출처 14개) — 저장본에 `[출처 N]` 이 남지 않고 주소 링크·끝 목록이 들어간다, 출처는 행 저장용으로 그대로 남는다', async () => {
        recordMessageSources('msg-1', SOURCES);
        const { cleanedResponse, extractedArtifacts } = await persistResponseArtifacts(RESPONSE, 's1', user, { clientMessageId: 'msg-1', language: 'ko' });
        const saved = mockInsert.mock.calls[0][0].content as string;
        expect(saved).not.toMatch(/\[출처\s*\d+\]/);
        expect(saved).toContain('관련 게시물 없음 [\\[1\\]](https://forum.cosmos.network/)');
        expect(saved).toContain('[\\[9\\]](https://help.x.com/ko/using-x/x-issues)');
        expect(saved).toContain('**출처**\n- **1.** [Cosmos Hub Forum](https://forum.cosmos.network/)\n- **9.** [x.com 관련 도움말 | X 고객센터](https://help.x.com/ko/using-x/x-issues)');
        expect(extractedArtifacts).toEqual([expect.objectContaining({ id: 'cosmos-report', content: saved, rewritten: true })]);
        // 채팅 본문(placeholder 로 바뀐 것)은 그대로 — 본문 인용은 웹 칩이 맡는다
        expect(cleanedResponse).toBe('보고서를 아티팩트로 정리했습니다 [출처 1].\n\n[[artifact:cosmos-report]]');
        // 아티팩트 저장이 출처를 꺼내 가지 않는다 — assistant 행 저장(request-persistence)이 그 뒤에 꺼낸다
        expect(takeMessageSources('msg-1')).toHaveLength(14);
    });

    it('코드 아티팩트의 `arr[1]`·주석의 `[출처 1]` 은 그대로 저장하고 다시 보내지 않는다', async () => {
        recordMessageSources('msg-2', SOURCES);
        const { extractedArtifacts } = await persistResponseArtifacts(CODE_RESPONSE, 's1', user, { clientMessageId: 'msg-2', language: 'ko' });
        expect(mockInsert.mock.calls[0][0].content).toBe('const arr = [1, 2];\nconsole.log(arr[1]); // [출처 1]');
        expect(extractedArtifacts[0].rewritten).toBeUndefined();
    });

    it('이 턴의 출처가 없으면(messageId 없음·기록 없음) 종전대로 원문을 저장한다', async () => {
        await persistResponseArtifacts(RESPONSE, 's1', user);
        await persistResponseArtifacts(RESPONSE, 's1', user, { clientMessageId: 'msg-none' });
        expect(mockInsert.mock.calls.map((c) => c[0].content)).toEqual([BODY, BODY]);
    });
});

describe('replayFallbackArtifacts — 이미 스트리밍한 아티팩트도 저장 전에 바뀌었으면 저장본으로 다시 보낸다', () => {
    it('rewritten 이면 같은 id 로 start·chunk(저장본 전체)·end, 아니면 스트리밍한 것은 다시 보내지 않는다', async () => {
        recordMessageSources('msg-3', SOURCES);
        const { extractedArtifacts } = await persistResponseArtifacts(`${RESPONSE}\n\n${CODE_RESPONSE}`, 's1', user, { clientMessageId: 'msg-3', language: 'ko' });
        const events: Array<Record<string, unknown>> = [];
        replayFallbackArtifacts((e) => events.push(e), 'msg-3', extractedArtifacts, new Set(['cosmos-report', 'arr']));
        expect(events.map((e) => [e.type, (e.artifact as { id?: string } | undefined)?.id ?? e.id])).toEqual([
            ['artifact_start', 'cosmos-report'], ['artifact_chunk', 'cosmos-report'], ['artifact_end', 'cosmos-report'],
        ]);
        expect(events[1].delta).toBe(mockInsert.mock.calls[0][0].content);
        expect(events[0].artifact).toEqual({ id: 'cosmos-report', kind: 'markdown', title: 'Cosmos Hub 커뮤니티 토론 동향 보고', lang: null });
    });

    it('스트리밍하지 않은 아티팩트(펜스 폴백 등)는 종전대로 보낸다', () => {
        const events: Array<Record<string, unknown>> = [];
        replayFallbackArtifacts((e) => events.push(e), 'm', [{ id: 'auto-1', kind: 'code', title: 't', lang: 'py', version: 1, content: 'x' }], new Set());
        expect(events.map((e) => e.type)).toEqual(['artifact_start', 'artifact_chunk', 'artifact_end']);
    });
});
