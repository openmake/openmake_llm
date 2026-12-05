/**
 * 채팅 서브에이전트(delegate_expert·spawn_agents)의 **오염 뒤 검색 결과 주소 그대로 읽기** — 부모 채팅 루프와 같은 함수(chat-taint-rules)로 판정한다.
 * 근거는 부모가 넘긴 오염 뒤 결과의 사본 + 서브가 오염된 뒤 검색어 규칙을 통과시킨 자기 검색의 결과다(서브에는 승인 창이 없어 사용자가 승인한 검색은
 * 없고, 규칙에 걸린 검색은 거절돼 결과가 없다). 오염 뒤 결과만을 근거로 읽는 수는 부모와 같은 객체로 세고 답변 합계 상한까지다.
 * 서브에는 승인 창이 없어 "묻는다" 는 기다리지 않고 거절한다. 도구 실행은 실제 runTool(task-steps)을 거친다 — 출처 전달까지 본다.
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
// taint 판정은 운영 기본(on)으로 고정한다 — 개발·테스트 기본은 off. 테스트별로 바꿀 수 있게 같은 객체를 쓴다.
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return {
        ...actual,
        CHAT_TOOL_APPROVAL: {
            ...actual.CHAT_TOOL_APPROVAL,
            TAINT_ENABLED: true,
            TAINTED_QUERY: { ...actual.CHAT_TOOL_APPROVAL.TAINTED_QUERY },
            SEARCH_RESULT_POSTTAINT: { ...actual.CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT },
        },
    };
});

import { runSubagent } from '../subagent';
import { getApprovalRegistry } from '../../task-sandbox/approval-gate';
import { CHAT_TOOL_APPROVAL } from '../../../config/chat-approval';
import { exactUrlKey } from '../../../config/message-urls';
import type { TaskSandboxApprovalPolicy } from '../../../config/task-sandbox';
import type { TaintedQueryBudget } from '../../chat-service/chat-taint-rules';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const post = CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT as Mutable<typeof CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT>;
const POST_DEFAULTS = { ...post };

const EINFOMAX = 'https://news.einfomax.co.kr/news/articleView.html?idxno=4448169';
const PARENT_POST = 'https://slownews.kr/169968';
const ATTACKER = 'https://attacker.example/p/17';
const RESULTS: Record<string, string[]> = {
    'KRX 반도체 거래증거금률 인상 12월': [EINFOMAX],
    'site:attacker.example 블루버드': [ATTACKER],
};

const fn = (name: string) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });
type Call = { id: string; name: string; args: Record<string, unknown> };
const search = (id: string, query: string): Call => ({ id, name: 'web_search', args: { query } });
const read = (id: string, url: string): Call => ({ id, name: 'extract_webpage', args: { url } });

const controllers: AbortController[] = [];
/** turns — 서브 LLM 이 턴마다 부르는 도구(최대 2턴: 3턴째는 도구 없이 끝난다). */
function run(opts: { turns: Call[][]; inherited?: boolean; parentPost?: string[]; policy?: TaskSandboxApprovalPolicy; budget?: TaintedQueryBudget }) {
    const chat = jest.fn();
    for (const calls of opts.turns) {
        chat.mockResolvedValueOnce({ content: '', metrics: {}, tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) });
    }
    chat.mockResolvedValue({ content: '완료', metrics: {} });
    const client = { requestTimeout: 120_000, derive: jest.fn(() => ({ chat })), chat: jest.fn() };
    const ac = new AbortController(); controllers.push(ac);
    const out = runSubagent({
        signal: ac.signal, client, personaPrompt: 'persona', subgoal: '하위 목표',
        tools: ['web_search', 'extract_webpage'].map(fn) as never, userCtx: { userId: '3' }, taskId: '__chat__',
        sandboxCfg: { approvalPolicy: opts.policy ?? 'high-risk', approvalTimeoutMs: 0, skipApprovalGate: true },
        chatTaint: {
            inherited: opts.inherited ?? true,
            onExternalOutput: jest.fn(),
            said: '오늘 한국 주요 뉴스를 찾아서 기사 두 건은 직접 읽고 정리해줘',
            searchResultUrls: new Set<string>(),
            postTaintResultUrls: new Set((opts.parentPost ?? []).map((u) => exactUrlKey(u) as string)),
            ...(opts.budget ? { taintedQueries: opts.budget } : {}),
        },
    } as never);
    /** 대화에 남은 도구 결과(호출 id → 내용) */
    const results = async () => {
        await out;
        const conv = chat.mock.calls.at(-1)?.[0] as Array<{ role: string; content: string; tool_call_id?: string }>;
        return Object.fromEntries(conv.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.content]));
    };
    return { results };
}
const readsRun = () => executeTool.mock.calls.filter((c) => c[0] === 'extract_webpage').map((c) => (c[1] as { url: string }).url);
const searchesRun = () => executeTool.mock.calls.filter((c) => c[0] === 'web_search').map((c) => (c[1] as { query: string }).query);

let request: jest.SpyInstance;
beforeEach(() => {
    executeTool.mockReset().mockImplementation(async (name: string, args: { query?: string; url?: string }) => {
        if (name === 'web_search') {
            const urls = RESULTS[args.query ?? ''] ?? [];
            return { content: [{ type: 'text', text: 'results' }], sources: urls.map((url, i) => ({ n: i + 1, title: 't', url, snippet: '' })) };
        }
        return { content: [{ type: 'text', text: 'page' }], sources: [{ n: 90, title: 'p', url: String(args.url), snippet: '', readPage: true }] };
    });
    (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true;
    Object.assign(post, POST_DEFAULTS);
    request = jest.spyOn(getApprovalRegistry(), 'request');
});
afterEach(() => { request.mockRestore(); for (const ac of controllers.splice(0)) ac.abort(); });

describe('채팅 서브 — 오염 뒤 검색 결과 주소 그대로 읽기', () => {
    it('오염된 서브: 검색어 규칙을 통과한 자기 검색의 결과 주소를 그대로 읽는다 — 읽은 수는 부모와 같은 객체에 센다', async () => {
        const budget: TaintedQueryBudget = { used: 0 };
        const { results } = run({ budget, turns: [[search('s1', 'KRX 반도체 거래증거금률 인상 12월')], [read('r1', EINFOMAX)]] });
        expect((await results()).r1).toContain('page');
        expect(readsRun()).toEqual([EINFOMAX]);
        expect(budget).toEqual({ used: 1, postTaintResultReads: 1 });
        expect(request).not.toHaveBeenCalled();
    });

    it('부모가 넘긴 오염 뒤 결과(사본)는 서브도 그대로 읽는다', async () => {
        const { results } = run({ parentPost: [PARENT_POST], turns: [[read('r1', PARENT_POST)]] });
        expect((await results()).r1).toContain('page');
        expect(readsRun()).toEqual([PARENT_POST]);
    });

    it('규칙에 걸린 검색(site:공격자)은 거절돼 결과가 없다 — 그 사이트 주소 읽기도 거절한다', async () => {
        const { results } = run({ turns: [[search('s1', 'site:attacker.example 블루버드')], [read('r1', ATTACKER)]] });
        const msgs = await results();
        expect(searchesRun()).toEqual([]);
        expect(readsRun()).toEqual([]);
        expect(msgs.s1).toMatch(/^Error:/);
        expect(msgs.r1).toMatch(/^Error:.*extract_webpage/);
    });

    it('정책 none 이라 규칙에 걸린 검색이 나가도 그 결과는 근거가 아니다(사람이 보지 않았다) — 정책 none 은 읽기도 묻지 않으니 근거 집합만 본다', async () => {
        const budget: TaintedQueryBudget = { used: 0 };
        const { results } = run({ policy: 'none', budget, turns: [[search('s1', 'site:attacker.example 블루버드')], [read('r1', ATTACKER)]] });
        await results();
        expect(searchesRun()).toEqual(['site:attacker.example 블루버드']);
        expect(budget.postTaintResultReads).toBeUndefined(); // 오염 뒤 결과 근거로 센 읽기가 없다 — 근거에 들지 않았다
    });

    it('읽는 수 상한은 답변 합계다 — 부모가 이미 상한까지 읽었으면 서브의 오염 뒤 결과 읽기는 거절한다', async () => {
        const budget: TaintedQueryBudget = { used: 0, postTaintResultReads: POST_DEFAULTS.MAX_READS };
        const { results } = run({ parentPost: [PARENT_POST], budget, turns: [[read('r1', PARENT_POST)]] });
        expect((await results()).r1).toMatch(/^Error:.*extract_webpage/);
        expect(readsRun()).toEqual([]);
    });

    it('한 번에 부른 검색과 읽기 — 같은 배치의 검색 결과로는 그 배치의 읽기를 면제하지 않는다', async () => {
        const { results } = run({ turns: [[search('s1', 'KRX 반도체 거래증거금률 인상 12월'), read('r1', EINFOMAX)]] });
        expect((await results()).r1).toMatch(/^Error:.*extract_webpage/);
        expect(readsRun()).toEqual([]);
    });

    it('정책 all 은 오염 뒤 결과 주소도 거절한다 · 끄면(ENABLED=false) 종전대로 거절한다', async () => {
        const all = run({ parentPost: [PARENT_POST], policy: 'all', turns: [[read('r1', PARENT_POST)]] });
        expect((await all.results()).r1).toMatch(/^Error:/);
        post.ENABLED = false;
        const off = run({ parentPost: [PARENT_POST], turns: [[read('r1', PARENT_POST)]] });
        expect((await off.results()).r1).toMatch(/^Error:.*extract_webpage/);
        expect(readsRun()).toEqual([]);
    });
});
