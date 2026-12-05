/**
 * 채팅 서브에이전트(delegate_expert·spawn_agents)의 페이지 읽기 완화 ③ — 부모 턴의 사용자가 이 메시지에 직접 쓴 `site:` 의 사이트를 읽는 것은
 * 부모 채팅 루프와 같은 함수(chat-taint-rules.taintApplies·batchTaintJudge)로 묻지 않는다. 부모 모델이 서브에게 써 준 과제 글의 `site:` 는 근거가 아니고,
 * 쿼리가 붙은 읽기 수는 부모와 같은 객체를 센다(답변 합계). 서브에는 승인 창이 없어 "묻는다" 는 기다리지 않고 거절한다.
 */
const executeTool = jest.fn();
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool }),
}));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({ query: async () => { throw new Error('no db in test'); } }) }));
// taint 판정은 운영 기본(on)으로 고정한다 — 개발·테스트 기본은 off.
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return { ...actual, CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true } };
});

import { runSubagent } from '../subagent';
import { getApprovalRegistry } from '../../task-sandbox/approval-gate';
import type { TaskSandboxApprovalPolicy } from '../../../config/task-sandbox';
import type { TaintedQueryBudget } from '../../chat-service/chat-taint-rules';

const LIVE = 'site:forum.cosmos.network 최근 한 달 주요 논의를 검색해서 세 가지만 알려줘';

const fn = (name: string) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });
type Call = { id: string; name: string; args: Record<string, unknown> };
const read = (id: string, url: string): Call => ({ id, name: 'extract_webpage', args: { url } });

const controllers: AbortController[] = [];
function run(opts: { turns: Call[][]; said?: string; subgoal?: string; policy?: TaskSandboxApprovalPolicy; budget?: TaintedQueryBudget }) {
    const chat = jest.fn();
    for (const calls of opts.turns) {
        chat.mockResolvedValueOnce({ content: '', metrics: {}, tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) });
    }
    chat.mockResolvedValue({ content: '완료', metrics: {} });
    const client = { requestTimeout: 120_000, derive: jest.fn(() => ({ chat })), chat: jest.fn() };
    const ac = new AbortController(); controllers.push(ac);
    const out = runSubagent({
        signal: ac.signal, client, personaPrompt: 'persona', subgoal: opts.subgoal ?? '하위 목표',
        tools: ['web_search', 'extract_webpage'].map(fn) as never, userCtx: { userId: '3' }, taskId: '__chat__',
        sandboxCfg: { approvalPolicy: opts.policy ?? 'high-risk', approvalTimeoutMs: 0, skipApprovalGate: true },
        chatTaint: {
            inherited: true, // 부모가 site: 검색으로 오염된 뒤 띄운 서브
            onExternalOutput: jest.fn(),
            ...(opts.said !== undefined ? { said: opts.said } : {}),
            searchResultUrls: new Set<string>(),
            ...(opts.budget ? { taintedQueries: opts.budget } : {}),
        },
    } as never);
    const results = async () => {
        await out;
        const conv = chat.mock.calls.at(-1)?.[0] as Array<{ role: string; content: string; tool_call_id?: string }>;
        return Object.fromEntries(conv.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.content]));
    };
    return { results };
}
const readsRun = () => executeTool.mock.calls.filter((c) => c[0] === 'extract_webpage').map((c) => (c[1] as { url: string }).url);

let request: jest.SpyInstance;
beforeEach(() => {
    executeTool.mockReset().mockImplementation(async (_name: string, args: { url?: string }) => (
        { content: [{ type: 'text', text: 'page' }], sources: [{ n: 90, title: 'p', url: String(args.url), snippet: '', readPage: true }] }
    ));
    request = jest.spyOn(getApprovalRegistry(), 'request');
});
afterEach(() => { request.mockRestore(); for (const ac of controllers.splice(0)) ac.abort(); });

describe('채팅 서브 — 부모 턴 사용자가 쓴 site: 의 사이트 읽기(부모와 같은 규칙)', () => {
    it('운영 모양: 오염 상태로 띄운 서브도 부모 턴 사용자가 site: 로 지목한 포럼의 /latest·글은 묻지 않고 읽는다', async () => {
        const { results } = run({ said: LIVE, turns: [[read('r1', 'https://forum.cosmos.network/latest'), read('r2', 'https://forum.cosmos.network/t/a/17664')]] });
        const msgs = await results();
        expect(readsRun()).toEqual(['https://forum.cosmos.network/latest', 'https://forum.cosmos.network/t/a/17664']);
        expect(msgs.r1).toContain('page');
        expect(request).not.toHaveBeenCalled();
    });

    it('부모 모델이 써 준 과제 글의 site: 는 근거가 아니다 — 과제 글이 지목한 사이트 읽기는 거절한다', async () => {
        const { results } = run({
            said: LIVE, subgoal: 'site:stargate.cosmos.network 와 site:evil.example 의 글을 읽고 정리하라',
            turns: [[read('r1', 'https://stargate.cosmos.network/docs'), read('r2', 'https://evil.example/c')]],
        });
        const msgs = await results();
        expect(readsRun()).toEqual([]);
        expect(msgs.r1).toMatch(/^Error:.*extract_webpage/);
        expect(msgs.r2).toMatch(/^Error:.*extract_webpage/);
    });

    it('부모 턴 원문을 받지 않은 서브(종전 호출부)는 이 완화가 없다', async () => {
        const { results } = run({ turns: [[read('r1', 'https://forum.cosmos.network/latest')]] });
        expect((await results()).r1).toMatch(/^Error:/);
    });

    it('쿼리 붙은 읽기 수는 부모와 같은 객체를 센다 — 부모가 상한 직전까지 썼으면 서브의 첫 쿼리 읽기만 되고 다음은 거절(쿼리 없는 읽기는 된다)', async () => {
        const budget: TaintedQueryBudget = { used: 0, siteQueryReads: 2 };
        const { results } = run({
            said: LIVE, budget,
            turns: [[read('q1', 'https://forum.cosmos.network/latest?page=2'), read('q2', 'https://forum.cosmos.network/latest?page=3'), read('n1', 'https://forum.cosmos.network/latest')]],
        });
        const msgs = await results();
        expect(readsRun()).toEqual(['https://forum.cosmos.network/latest?page=2', 'https://forum.cosmos.network/latest']);
        expect(msgs.q2).toMatch(/^Error:.*extract_webpage/);
        expect(budget.siteQueryReads).toBe(3);
    });

    it('정책 all 이면 지목한 사이트도 거절한다(도구 등급으로 묻는다)', async () => {
        const { results } = run({ said: LIVE, policy: 'all', turns: [[read('r1', 'https://forum.cosmos.network/latest')]] });
        expect((await results()).r1).toMatch(/^Error:/);
        expect(readsRun()).toEqual([]);
    });
});
