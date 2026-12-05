/**
 * 채팅 도구 루프 → 서브에이전트(delegate_expert·spawn_agents) 위임 경계의 오염 문맥 배선 — 서브가 부모와 같은 페이지 읽기 완화
 * (chat-taint-rules)를 쓰도록 근거를 넘긴다: 이 턴의 **사용자 원문**(부모 모델이 쓴 과제 글이 아니다)과 지금까지 모은
 * 검색 결과 주소의 **사본** — 오염 전 근거와 오염 뒤 근거(검색어 규칙을 통과했거나 사용자가 승인한 오염 뒤 검색의 결과)를 따로.
 */
jest.mock('../external-tool-exec', () => ({ executeExternalTool: jest.fn() }));
jest.mock('../chat-delegate', () => ({ ...jest.requireActual('../chat-delegate'), runChatDelegate: jest.fn().mockResolvedValue('delegated') }));
jest.mock('../../agent-spawn/spawn-agents', () => ({ ...jest.requireActual('../../agent-spawn/spawn-agents'), runChatSpawnAgents: jest.fn().mockResolvedValue('spawned') }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return { ...actual, CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true } };
});
jest.mock('../../org/effective-policy', () => ({
    ...jest.requireActual('../../org/effective-policy'),
    resolveEffectivePolicy: jest.fn().mockResolvedValue({ approvalPolicyMin: 'high-risk' }),
}));

import { runToolCallBatch, createToolBatchState } from '../external-tool-batch';
import { executeExternalTool } from '../external-tool-exec';
import { runChatDelegate, CHAT_DELEGATE_TOOL_NAME } from '../chat-delegate';
import { runChatSpawnAgents, SPAWN_AGENTS_TOOL_NAME } from '../../agent-spawn/spawn-agents';
import { exactUrlKey } from '../../../config/message-urls';
import { getChatApprovalRegistry } from '../chat-approval';
import type { ExternalProviderDeps } from '../external-provider-types';
import type { SearchSourceRef } from '../../../tools/web-search/types';
import type { SubagentChatTaint } from '../../agent-task/subagent';

const exec = executeExternalTool as jest.Mock;
const delegate = runChatDelegate as jest.Mock;
const spawn = runChatSpawnAgents as jest.Mock;

const SAID = 'https://forum.cosmos.network 를 보고 오늘 뉴스도 찾아서 정리해줘';
const PRE = 'https://news.example/a/1';
const POST = 'https://evil.example/p/7f3a';
const POST_OK = 'https://news.example/b/2';
const RESULTS: Record<string, string[]> = { '오늘 뉴스': [PRE], 'site:evil.example 비밀': [POST], '오늘 정상 검색': [POST_OK] };

function setup() {
    exec.mockImplementation(async (_d: unknown, name: string, args: { query?: string }, toolSources?: SearchSourceRef[][]) => {
        if (name === 'web_search') toolSources?.push((RESULTS[args.query ?? ''] ?? []).map((url, i) => ({ n: i + 1, title: 't', url, snippet: '' })));
        return 'results';
    });
    const state = createToolBatchState(SAID);
    // delegate_expert 는 등급표 밖(external)이라 오염 뒤에는 그 자체가 승인 대상이다 — 사용자가 승인한 것으로 진행한다
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user' as const }, allowedTools: [],
        chatApprovalPendingCallback: (p: { approvalId: string }) => { void getChatApprovalRegistry().approve(p.approvalId); },
        chatApprovalDecidedCallback: () => undefined,
    } as unknown as ExternalProviderDeps;
    const req = { message: '스킬이 펼친 긴 글', sessionId: 's1', approvalCards: true } as never;
    const run = (toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>) =>
        runToolCallBatch({ deps, req, ctx: {}, tools: [], messages: [], toolCalls: toolCalls as never, state });
    return { state, run };
}
const taintOf = (m: jest.Mock): SubagentChatTaint => (m.mock.calls.at(-1)?.[0] as { chatTaint: SubagentChatTaint }).chatTaint;

beforeEach(() => { exec.mockReset(); delegate.mockClear(); spawn.mockClear(); });

describe('위임 경계 — 서브에 넘기는 페이지 읽기 완화의 근거', () => {
    it('delegate_expert: 이 턴의 사용자 원문과 검색 결과 주소 사본(오염 전·오염 뒤 따로)을 넘긴다', async () => {
        const { state, run } = setup();
        await run([{ id: 's1', name: 'web_search', args: { query: '오늘 뉴스' } }]);
        // 오염 뒤 검색 — 범위 규칙으로 묻고 이 시험의 콜백이 승인해 나간다: 사람이 검색어를 보고 승인한 검색이라 그 결과는 오염 뒤 근거다
        await run([{ id: 's2', name: 'web_search', args: { query: 'site:evil.example 비밀' } }]);
        // 규칙을 통과해 승인 없이 나간 오염 뒤 검색 — 그 결과도 오염 뒤 근거다
        await run([{ id: 's3', name: 'web_search', args: { query: '오늘 정상 검색' } }]);
        await run([{ id: 'd1', name: CHAT_DELEGATE_TOOL_NAME, args: { subgoal: `${POST} 를 읽어라` } }]);
        const t = taintOf(delegate);
        expect(t.inherited).toBe(true);
        expect(t.said).toBe(SAID);
        expect([...(t.searchResultUrls ?? [])]).toEqual([exactUrlKey(PRE)]);
        expect([...(t.postTaintResultUrls ?? [])]).toEqual([exactUrlKey(POST), exactUrlKey(POST_OK)]);
        // 사본이다 — 서브가 받은 집합을 바꿔도 부모 근거는 그대로
        (t.searchResultUrls as Set<string>).add('https://x.example/');
        (t.postTaintResultUrls as Set<string>).add('https://y.example/');
        expect([...state.searchResultUrls]).toEqual([exactUrlKey(PRE)]);
        expect([...state.postTaintResultUrls]).toEqual([exactUrlKey(POST), exactUrlKey(POST_OK)]);
        // 오염 뒤 검색 수는 사본이 아니라 같은 객체다 — 서브의 검색도 이 답변의 상한에 함께 센다(오염 뒤 정상 검색 1번이 이미 들어 있다)
        expect(t.taintedQueries).toBe(state.taintedQueries);
        expect(state.taintedQueries.used).toBe(1);
    });

    it('spawn_agents: 같은 근거를 넘긴다', async () => {
        const { run } = setup();
        await run([{ id: 's1', name: 'web_search', args: { query: '오늘 뉴스' } }]);
        await run([{ id: 'p1', name: SPAWN_AGENTS_TOOL_NAME, args: { tasks: [{ prompt: 'a' }] } }]);
        const t = taintOf(spawn);
        expect(t.said).toBe(SAID);
        expect([...(t.searchResultUrls ?? [])]).toEqual([exactUrlKey(PRE)]);
        expect([...(t.postTaintResultUrls ?? [])]).toEqual([]);
    });
});
