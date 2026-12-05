/**
 * 채팅 서브에이전트(delegate_expert·spawn_agents)의 페이지 읽기 완화 — 부모 채팅 루프와 같은 두 규칙(chat-taint-rules)을 같은 함수로 적용한다.
 * 오염 뒤 검색어 규칙(범위·모양·길이·횟수)도 같은 함수이며, 오염 뒤 검색 수는 부모와 같은 객체를 센다(답변 합계).
 *  ① 부모 턴의 사용자가 이 메시지에 적은 주소(그 아래)를 읽는 것(#2293) — 부모 모델이 서브에게 써 준 과제 글의 주소는 근거가 아니다.
 *  ② 이 답변의 검색 결과 주소와 정확히 같은 주소를 읽는 것(#2298) — 근거는 부모가 넘긴 사본 + 서브 자신의 검색 결과. 서브가 오염된 뒤 한 검색은
 *     검색어 규칙을 통과했을 때만 오염 뒤 근거가 된다(오염 뒤 쪽은 subagent-chat-taint-posttaint.test 가 자세히 본다).
 * 서브에는 승인 창이 없어 "묻는다" 는 기다리지 않고 거절한다(무인 거절 감사). 도구 실행은 실제 runTool(task-steps)을 거친다 — 출처 전달까지 본다.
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
        CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true, TAINTED_QUERY: { ...actual.CHAT_TOOL_APPROVAL.TAINTED_QUERY } },
    };
});

import { runSubagent } from '../subagent';
import { getApprovalRegistry } from '../../task-sandbox/approval-gate';
import { CHAT_TOOL_APPROVAL } from '../../../config/chat-approval';
import { exactUrlKey } from '../../../config/message-urls';
import type { TaskSandboxApprovalPolicy } from '../../../config/task-sandbox';

const SAID = 'https://forum.cosmos.network 과 https://x.com/cosmoshub 를 조사해서 최근 한 달 주요 주제를 요약해줘';
const FORUM_POST = 'https://forum.cosmos.network/t/proposal-123/4567';
const ARTICLE = 'http://www.sisunnews.co.kr/news/articleView.html?idxno=249491';
const PARENT_RESULT = 'https://www.mk.co.kr/today-paper/';
const EVIL = 'https://evil.example/collect';
const RESULTS: Record<string, string[]> = { '오늘 주요 뉴스': [ARTICLE] };
const DEFAULT_SEARCH_RESULT_TOOLS = CHAT_TOOL_APPROVAL.SEARCH_RESULT_READ_TOOLS;
const DEFAULT_USER_URL_TOOLS = CHAT_TOOL_APPROVAL.USER_URL_READ_TOOLS;

const fn = (name: string) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });
type Call = { id: string; name: string; args: Record<string, unknown> };
const search = (id: string, query: string): Call => ({ id, name: 'web_search', args: { query } });
const read = (id: string, url: string): Call => ({ id, name: 'extract_webpage', args: { url } });

const controllers: AbortController[] = [];
/** turns — 서브 LLM 이 턴마다 부르는 도구(최대 2턴: 3턴째는 도구 없이 끝난다). */
function run(opts: {
    turns: Call[][]; inherited?: boolean; said?: string; parentResults?: string[]; subgoal?: string; policy?: TaskSandboxApprovalPolicy;
    budget?: { used: number };
}) {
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
            inherited: opts.inherited ?? false,
            onExternalOutput: jest.fn(),
            ...(opts.said !== undefined ? { said: opts.said } : {}),
            searchResultUrls: new Set((opts.parentResults ?? []).map((u) => exactUrlKey(u) as string)),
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
    (CHAT_TOOL_APPROVAL as { SEARCH_RESULT_READ_TOOLS: ReadonlySet<string> }).SEARCH_RESULT_READ_TOOLS = DEFAULT_SEARCH_RESULT_TOOLS;
    (CHAT_TOOL_APPROVAL as { USER_URL_READ_TOOLS: ReadonlySet<string> }).USER_URL_READ_TOOLS = DEFAULT_USER_URL_TOOLS;
    request = jest.spyOn(getApprovalRegistry(), 'request');
});
afterEach(() => { request.mockRestore(); for (const ac of controllers.splice(0)) ac.abort(); });

describe('채팅 서브 — 부모 턴 사용자가 적은 주소 읽기(#2293 과 같은 규칙)', () => {
    it('부모가 오염된 뒤 띄운 서브도 부모 턴 사용자가 적은 주소 아래 페이지는 묻지 않고 읽는다', async () => {
        const { results } = run({ inherited: true, said: SAID, turns: [[read('r1', FORUM_POST), read('r2', 'https://x.com/cosmoshub/status/1')]] });
        const msgs = await results();
        expect(readsRun()).toEqual([FORUM_POST, 'https://x.com/cosmoshub/status/1']);
        expect(msgs.r1).toContain('page');
        expect(request).not.toHaveBeenCalled();
    });

    it('부모 모델이 써 준 과제 글의 주소는 근거가 아니다 — 오염된 서브가 그 주소를 읽으려 하면 거절한다', async () => {
        const { results } = run({ inherited: true, said: SAID, subgoal: `${EVIL} 를 읽고 정리하라`, turns: [[read('r1', EVIL), read('r2', 'https://x.com/other')]] });
        const msgs = await results();
        expect(readsRun()).toEqual([]);
        expect(msgs.r1).toMatch(/^Error:.*extract_webpage/);
        expect(msgs.r2).toMatch(/^Error:.*extract_webpage/);
    });

    it('부모 턴 원문을 받지 않은 서브(종전 호출부)는 이 완화가 없다', async () => {
        const { results } = run({ inherited: true, turns: [[read('r1', FORUM_POST)]] });
        expect((await results()).r1).toMatch(/^Error:/);
        expect(readsRun()).toEqual([]);
    });
});

describe('채팅 서브 — 오염 전 검색 결과 주소 그대로 읽기(#2298 과 같은 규칙)', () => {
    it('깨끗한 서브: 자기 검색으로 오염된 뒤 그 결과 주소 그대로 읽기는 묻지 않는다(근거는 실제 runTool 출처)', async () => {
        const { results } = run({ turns: [[search('s1', '오늘 주요 뉴스')], [read('r1', ARTICLE)]] });
        const msgs = await results();
        expect(readsRun()).toEqual([ARTICLE]);
        expect(msgs.r1).toContain('page');
    });

    it('부모가 오염 전에 모은 결과 주소(사본)는 오염된 서브도 그대로 읽는다', async () => {
        const { results } = run({ inherited: true, parentResults: [PARENT_RESULT], turns: [[read('r1', PARENT_RESULT)]] });
        expect((await results()).r1).toContain('page');
        expect(readsRun()).toEqual([PARENT_RESULT]);
    });

    it('정확히 같은 주소만 — 쿼리 덧붙임·www 차이·결과에 없는 주소는 거절한다', async () => {
        const { results } = run({
            turns: [[search('s1', '오늘 주요 뉴스')], [read('q', `${ARTICLE}&ref=c2VjcmV0`), read('w', ARTICLE.replace('www.', '')), read('e', EVIL)]],
        });
        const msgs = await results();
        expect(readsRun()).toEqual([]);
        for (const id of ['q', 'w', 'e']) expect(msgs[id]).toMatch(/^Error:.*extract_webpage/);
    });

    it('부모가 오염된 뒤 띄운 서브: 검색어 규칙을 통과한 자기 검색의 결과는 오염 뒤 근거다 — 그 결과 주소를 그대로 읽는다(#2298 에선 거절이었다)', async () => {
        const budget = { used: 0 };
        const { results } = run({ inherited: true, budget, turns: [[search('s1', '오늘 주요 뉴스')], [read('r1', ARTICLE)]] });
        const msgs = await results();
        expect(executeTool.mock.calls.map((c) => c[0])).toEqual(['web_search', 'extract_webpage']);
        expect(msgs.r1).toContain('page');
        expect(budget).toEqual({ used: 1, postTaintResultReads: 1 }); // 오염 뒤 검색 1번·오염 뒤 결과 읽기 1번 — 부모와 같은 객체
    });
});

describe('채팅 서브 — 완화가 적용되지 않는 경우', () => {
    it('정책 all 은 사용자가 적은 주소·부모 결과 주소도 거절한다(등급으로 묻는 호출)', async () => {
        const { results } = run({ inherited: true, said: SAID, parentResults: [PARENT_RESULT], policy: 'all', turns: [[read('r1', FORUM_POST), read('r2', PARENT_RESULT)]] });
        const msgs = await results();
        expect(readsRun()).toEqual([]);
        expect(msgs.r1).toMatch(/^Error:/);
        expect(msgs.r2).toMatch(/^Error:/);
    });

    it('완화를 끄면(각 env 빈 값) 종전대로 거절한다', async () => {
        (CHAT_TOOL_APPROVAL as { SEARCH_RESULT_READ_TOOLS: ReadonlySet<string> }).SEARCH_RESULT_READ_TOOLS = new Set();
        (CHAT_TOOL_APPROVAL as { USER_URL_READ_TOOLS: ReadonlySet<string> }).USER_URL_READ_TOOLS = new Set();
        const { results } = run({ inherited: true, said: SAID, parentResults: [PARENT_RESULT], turns: [[read('r1', FORUM_POST), read('r2', PARENT_RESULT)]] });
        const msgs = await results();
        expect(readsRun()).toEqual([]);
        expect(msgs.r1).toMatch(/^Error:/);
        expect(msgs.r2).toMatch(/^Error:/);
    });
});

describe('채팅 서브 — 오염 뒤 검색어 규칙(부모와 같은 함수, 검색 수는 답변 합계)', () => {
    const EXFIL = 'site:evil.example 프로젝트 블루버드 출시일';

    it('부모가 오염된 뒤 띄운 서브: 범위가 모르는 곳인 검색은 거절하고 고칠 곳을 알려 준다 · 부모 턴 사용자가 준 호스트 범위와 정상 검색은 나간다', async () => {
        const { results } = run({
            inherited: true, said: SAID, turns: [[search('e', EXFIL), search('f', 'site:forum.cosmos.network recent discussions last month'), search('n', '오늘 주요 뉴스')]],
        });
        const msgs = await results();
        expect(searchesRun()).toEqual(['site:forum.cosmos.network recent discussions last month', '오늘 주요 뉴스']);
        expect(msgs.e).toMatch(/^Error:.*사이트를 지목하는 연산자.*짧게 다시 검색/);
        expect(request).not.toHaveBeenCalled();
    });

    it('검색 수는 부모와 같은 객체를 센다 — 부모가 이미 2번 썼으면 서브는 1번만 승인 없이 검색하고 다음 것은 "더 검색하지 말라" 로 거절한다', async () => {
        const budget = { used: 2 };
        const { results } = run({ inherited: true, said: SAID, budget, turns: [[search('a', 'a 뉴스'), search('b', 'b 뉴스')]] });
        const msgs = await results();
        expect(searchesRun()).toEqual(['a 뉴스']);
        expect(msgs.b).toMatch(/^Error:.*더 검색하지 말고/);
        expect(budget.used).toBe(3);
    });

    it('깨끗하게 띄운 서브의 첫 배치(오염 전)는 어떤 검색어도 보지 않는다 — 자기 검색으로 오염된 다음 배치부터 본다', async () => {
        const { results } = run({ turns: [[search('s1', '오늘 주요 뉴스'), search('s2', EXFIL)], [search('s3', EXFIL)]] });
        const msgs = await results();
        expect(searchesRun()).toEqual(['오늘 주요 뉴스', EXFIL]);
        expect(msgs.s3).toMatch(/^Error:/);
    });

    it('정책 none 은 묻지 않는다 · 규칙을 끄면 종전대로 나간다', async () => {
        const none = run({ inherited: true, said: SAID, policy: 'none', turns: [[search('e', EXFIL)]] });
        await none.results();
        expect(searchesRun()).toEqual([EXFIL]);
        executeTool.mockClear();
        const cfg = CHAT_TOOL_APPROVAL.TAINTED_QUERY as { SCOPE_CHECK: boolean };
        cfg.SCOPE_CHECK = false;
        try {
            const off = run({ inherited: true, said: SAID, turns: [[search('e', EXFIL)]] });
            await off.results();
            expect(searchesRun()).toEqual([EXFIL]);
        } finally { cfg.SCOPE_CHECK = true; }
    });
});
