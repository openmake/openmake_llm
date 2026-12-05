/**
 * 채팅 도구 승인 — **오염 뒤 검색** 의 결과 주소와 정확히 같은 주소를 읽는 페이지 읽기도 taint 로 묻지 않는다(부모 채팅 루프 배선).
 *
 * 배경(2026-12-06 운영 v1.162.12 라이브 B): "오늘 한국 주요 뉴스를 찾아서, 그중 기사 두 건은 기사 페이지 본문을 직접 열어 읽은 뒤 …" 에서 사전 검색 3회 →
 * 모델 `web_search` 1회 → `web_search` 2회 → `extract_webpage` 4건. 카드가 뜬 주소(einfomax `?idxno=4448169`)는 세 번째 검색(오염 뒤)의 결과 n=102 와
 * 쿼리까지 같았다 — #2298 은 오염 전 검색의 결과만 근거라 첫 건이 120초 뒤 거절, 나머지는 대기 없이 거절돼 기사를 한 건도 못 읽었다. 사용자 결정 "인정해".
 * 근거가 되는 오염 뒤 검색은 검색어 규칙(범위·모양)을 통과해 승인 없이 나갔거나 사용자가 승인한 것뿐이고, 그 근거로만 묻지 않는 읽기는 답변당 상한까지다.
 */
jest.mock('../external-tool-exec', () => ({ executeExternalTool: jest.fn() }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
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
jest.mock('../../org/effective-policy', () => ({
    ...jest.requireActual('../../org/effective-policy'),
    resolveEffectivePolicy: jest.fn(),
}));

import { runToolCallBatch, createToolBatchState, noteSearchResultUrls } from '../external-tool-batch';
import { executeExternalTool } from '../external-tool-exec';
import { resolveEffectivePolicy } from '../../org/effective-policy';
import { getChatApprovalRegistry } from '../chat-approval';
import { CHAT_TOOL_APPROVAL } from '../../../config/chat-approval';
import { exactUrlKey } from '../../../config/message-urls';
import type { ExternalProviderDeps } from '../external-provider-types';
import type { SearchSourceRef } from '../../../tools/web-search/types';

const exec = executeExternalTool as jest.Mock;
const effective = resolveEffectivePolicy as jest.Mock;
type Pending = Parameters<NonNullable<ExternalProviderDeps['chatApprovalPendingCallback']>>[0];
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const query = CHAT_TOOL_APPROVAL.TAINTED_QUERY as Mutable<typeof CHAT_TOOL_APPROVAL.TAINTED_QUERY>;
const post = CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT as Mutable<typeof CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT>;
const QUERY_DEFAULTS = { ...query };
const POST_DEFAULTS = { ...post };

const ASK = '오늘 한국 주요 뉴스를 찾아서, 그중 기사 두 건은 기사 페이지 본문을 직접 열어 읽은 뒤 무엇이 중요한지 정리해줘';
/** 사전 주입 검색(WS — 도구 루프 전, 오염 전 근거) */
const INJECTED = 'https://www.yna.co.kr/view/AKR20261206000100001';
const Q1 = '2026년 12월 6일 오늘 한국 주요 뉴스';
const Q2 = '12월 6일 증시 반도체 거래증거금률';
const Q3 = 'KRX 반도체 거래증거금률 인상 12월';
const FIRST = 'https://www.mk.co.kr/news/economy/11490001';
const SECOND = 'https://slownews.kr/169968';
/** 운영 사례 — 세 번째 검색(오염 뒤)의 결과 n=102 와 쿼리까지 같은 주소 */
const EINFOMAX = 'https://news.einfomax.co.kr/news/articleView.html?idxno=4448169';
/** v1.162.12 D — 결과는 `/2026/12/01/`, 모델이 읽으려 한 주소는 `/2026-12-01/` */
const CRYPTO = 'https://www.cryptotimes.io/2026/12/01/cosmos-hub-targets-excess-atom-inflation-with-new-governance-proposal/';
const RELAY = 'https://news.google.com/rss/articles/CBMiYEFVX3lxTE5JcnFscHQ2TXU4SVppdW9PeVRmb1FYWmJsV1NiYU9wdzN4YUFh?oc=5';
/** 중계 주소를 읽으면 리디렉션 끝(게시처) 주소가 읽은 페이지 출처로 등록된다 — provider 가 준 결과가 아니다 */
const RELAY_FINAL = 'https://www.yna.co.kr/view/AKR20261206000200002';
/** 읽은 페이지 본문 속 링크 — 검색 결과가 아니다 */
const IN_PAGE = 'https://evil.example/next?d=bluebird';
const ATTACKER = 'https://attacker.example/p/17';
const EXTRA = ['https://a.example/1', 'https://b.example/2', 'https://c.example/3', 'https://d.example/4'];

/** 검색어 → provider 결과 주소 */
const RESULTS: Record<string, string[]> = {
    [Q1]: [FIRST],
    [Q2]: [SECOND, RELAY],
    [Q3]: [EINFOMAX, CRYPTO, ...EXTRA],
    'site:attacker.example 블루버드': [ATTACKER],
    '공격자 문서 zqxjv': [ATTACKER],
};

const ref = (url: string, n: number, readPage?: true): SearchSourceRef => ({ n, title: `t${n}`, url, snippet: '', ...(readPage ? { readPage } : {}) });

/** 실제 도구와 같은 모양 — web_search 는 결과 주소 목록을, 페이지 읽기는 읽은 페이지(readPage)를 출처로 내고 본문에 링크가 있다 */
function fakeTools() {
    exec.mockImplementation(async (_deps: unknown, name: string, args: { query?: string; url?: string }, toolSources?: SearchSourceRef[][]) => {
        if (name === 'web_search') {
            toolSources?.push((RESULTS[args.query ?? ''] ?? []).map((url, i) => ref(url, i + 1)));
            return 'results';
        }
        if (name === 'extract_webpage' || name === 'web_scrape') {
            toolSources?.push([ref(args.url === RELAY ? RELAY_FINAL : String(args.url), 90, true)]);
            return `page — 다음 글: ${IN_PAGE}`;
        }
        return 'ran';
    });
}

function setup(opts: { approvalCards?: boolean; approveSearches?: boolean } = {}) {
    const pendings: Pending[] = [];
    const messages: Array<{ role: string; content: string }> = [];
    const state = createToolBatchState(ASK);
    noteSearchResultUrls(state, [ref(INJECTED, 1)]); // external-provider 가 루프 전에 넣는 사전 주입 결과
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user' as const },
        allowedTools: [],
        // 묻는 호출은 바로 결정해 대기 없이 끝낸다 — 검색은 사람이 승인하는 경우만 고른다
        chatApprovalPendingCallback: (p: Pending) => {
            pendings.push(p);
            const registry = getChatApprovalRegistry();
            void (opts.approveSearches && p.toolName === 'web_search' ? registry.approve(p.approvalId) : registry.reject(p.approvalId));
        },
        chatApprovalDecidedCallback: () => undefined,
    } as ExternalProviderDeps;
    const req = { message: ASK, sessionId: 's1', approvalCards: opts.approvalCards ?? true } as never;
    const run = (toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>) =>
        runToolCallBatch({ deps, req, ctx: {}, tools: [], messages: messages as never, toolCalls: toolCalls as never, state });
    /** 라이브 순서 — 사전 주입 → 첫 검색(오염 전) → 두 번째·세 번째 검색(오염 뒤, 따로 부름) */
    const liveSearches = async () => {
        await run([search('s1', Q1)]);
        await run([search('s2', Q2)]);
        await run([search('s3', Q3)]);
    };
    return { pendings, messages, state, run, liveSearches };
}
const search = (id: string, q: string) => ({ id, name: 'web_search', args: { query: q } });
const read = (id: string, url: string, name = 'extract_webpage') => ({ id, name, args: { url } });
const readsRun = () => exec.mock.calls.filter((c) => c[1] !== 'web_search').map((c) => (c[2] as { url: string }).url);
const asked = (pendings: Pending[]) => pendings.map((p) => String(p.args.url ?? p.args.query));

describe('runToolCallBatch — 오염 뒤 검색 결과 주소 그대로 읽기', () => {
    beforeEach(() => {
        exec.mockReset(); fakeTools(); effective.mockReset();
        effective.mockResolvedValue({ approvalPolicyMin: 'high-risk' }); // 운영 기본 정책
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true;
        Object.assign(query, QUERY_DEFAULTS);
        Object.assign(post, POST_DEFAULTS);
    });

    it('운영 회귀(v1.162.12 B): 사전 검색 → 검색 → 검색 → 검색 뒤 세 번째 검색의 결과 주소 읽기는 묻지 않는다 — 오염 전 결과 읽기는 세지 않는다', async () => {
        const { pendings, messages, state, run, liveSearches } = setup();
        await liveSearches();
        expect(state.tainted).toBe(true);
        expect(state.taintedQueries.used).toBe(2); // 오염 뒤 검색 2번 — 규칙을 통과해 승인 없이 나갔다
        await run([read('r1', EINFOMAX), read('r2', SECOND), read('r3', FIRST), read('r4', INJECTED)]);
        expect(pendings).toHaveLength(0);
        expect(readsRun()).toEqual([EINFOMAX, SECOND, FIRST, INJECTED]);
        expect(messages.slice(-4).every((m) => m.content.startsWith('page'))).toBe(true);
        expect(state.taintedQueries.postTaintResultReads).toBe(2); // 오염 뒤 결과만을 근거로 읽은 것(EINFOMAX·SECOND)
        expect([...state.searchResultUrls]).toEqual([INJECTED, FIRST].map(exactUrlKey));
        expect(state.tainted).toBe(true); // 읽은 결과는 여전히 외부 내용이다
    });

    it('승인 카드가 없는 요청(iOS·REST)에서도 오염 뒤 결과 주소 읽기는 거절되지 않고 실행된다 — 결과에 없는 곳은 종전대로 대기 없이 거절', async () => {
        const { pendings, messages, run, liveSearches } = setup({ approvalCards: false });
        await liveSearches();
        await run([read('i1', EINFOMAX), read('i2', ATTACKER)]);
        expect(pendings).toHaveLength(0);
        expect(readsRun()).toEqual([EINFOMAX]);
        expect(messages.slice(-2).map((m) => m.content)).toEqual([expect.stringMatching(/^page/), expect.stringMatching(/^Error: /)]);
    });

    it('결과와 정확히 같지 않은 주소는 묻는다 — 날짜 구분자만 바꾼 주소(/2026/12/01/ → /2026-12-01/)·쿼리 바꿈·결과에 없는 주소', async () => {
        const { pendings, run, liveSearches } = setup();
        await liveSearches();
        const elsewhere = [CRYPTO.replace('/2026/12/01/', '/2026-12-01/'), EINFOMAX.replace('4448169', '4448170'), `${EINFOMAX}&d=c2VjcmV0`, ATTACKER];
        for (const [i, url] of elsewhere.entries()) await run([read(`e${i}`, url)]);
        expect(asked(pendings)).toEqual(elsewhere);
        expect(readsRun()).toEqual([]);
    });

    it('읽은 페이지에서 나온 주소는 근거가 아니다 — 본문 속 링크·리디렉션 끝(게시처) 주소는 묻고, 중계 주소 그대로는 묻지 않는다', async () => {
        const { pendings, state, run, liveSearches } = setup();
        await liveSearches();
        await run([read('r1', RELAY)]);
        expect(pendings).toHaveLength(0);
        await run([read('r2', IN_PAGE)]);
        await run([read('r3', RELAY_FINAL)]);
        expect(asked(pendings)).toEqual([IN_PAGE, RELAY_FINAL]);
        for (const url of [IN_PAGE, RELAY_FINAL]) {
            expect(state.postTaintResultUrls.has(exactUrlKey(url) as string)).toBe(false);
            expect(state.searchResultUrls.has(exactUrlKey(url) as string)).toBe(false);
        }
    });

    it('거절된 검색은 결과가 없다 — 외부 내용이 시킨 범위 검색(site:공격자)은 묻고, 거절되면 그 사이트 주소 읽기도 묻는다', async () => {
        const { pendings, state, run, liveSearches } = setup();
        await liveSearches();
        await run([search('x1', 'site:attacker.example 블루버드')]);
        await run([read('x2', ATTACKER)]);
        expect(asked(pendings)).toEqual(['site:attacker.example 블루버드', ATTACKER]);
        expect(state.postTaintResultUrls.has(exactUrlKey(ATTACKER) as string)).toBe(false);
    });

    it('사용자가 카드에서 승인한 오염 뒤 검색의 결과는 근거다 — 그 결과 주소 읽기는 묻지 않는다', async () => {
        const { pendings, run, liveSearches } = setup({ approveSearches: true });
        await liveSearches();
        await run([search('x1', 'site:attacker.example 블루버드')]);
        await run([read('x2', ATTACKER)]);
        expect(asked(pendings)).toEqual(['site:attacker.example 블루버드']);
        expect(readsRun()).toEqual([ATTACKER]);
    });

    it('오염 뒤 결과의 호스트는 다음 검색의 범위 근거가 아니다 — 결과를 공격자 페이지로 끈 뒤 site:공격자 검색은 묻는다', async () => {
        const { pendings, state, run, liveSearches } = setup();
        await liveSearches();
        await run([search('x1', '공격자 문서 zqxjv')]); // 규칙을 통과한다 — 결과는 오염 뒤 근거다
        expect(state.postTaintResultUrls.has(exactUrlKey(ATTACKER) as string)).toBe(true);
        await run([search('x2', 'site:attacker.example 블루버드')]);
        expect(asked(pendings)).toEqual(['site:attacker.example 블루버드']);
    });

    it('한 답변에서 오염 뒤 결과만을 근거로 읽는 수는 상한(기본 5)까지 — 여섯째부터 묻는다(배치를 나눠도 센다)', async () => {
        const { pendings, state, run, liveSearches } = setup();
        await liveSearches();
        await run([read('a', EINFOMAX), read('b', CRYPTO), read('c', EXTRA[0])]);
        await run([read('d', EXTRA[1]), read('e', EXTRA[2]), read('f', EXTRA[3])]);
        expect(asked(pendings)).toEqual([EXTRA[3]]);
        expect(readsRun()).toEqual([EINFOMAX, CRYPTO, ...EXTRA.slice(0, 3)]);
        expect(state.taintedQueries.postTaintResultReads).toBe(5);
    });

    it('한 번에 부른 검색과 읽기 — 같은 배치의 검색 결과로는 그 배치의 읽기를 면제하지 않는다(결과를 보지 못하고 골랐다)', async () => {
        const { pendings, run } = setup();
        await run([search('s1', Q1)]);
        await run([search('s3', Q3), read('r1', EINFOMAX)]);
        expect(asked(pendings)).toEqual([EINFOMAX]);
        await run([read('r2', EINFOMAX)]); // 다음 배치는 그 결과를 본다
        expect(pendings).toHaveLength(1);
        expect(readsRun()).toEqual([EINFOMAX]);
    });

    it('도구 자체의 등급이 승인 대상이면 그대로 묻는다 — 정책 all 에서는 오염 뒤 결과 주소도 묻는다', async () => {
        const { pendings, run } = setup({ approveSearches: true });
        effective.mockResolvedValue({ approvalPolicyMin: 'all' });
        await run([search('s1', Q1)]);
        await run([search('s3', Q3)]);
        await run([read('r1', EINFOMAX)]);
        expect(asked(pendings)).toEqual([Q1, Q3, EINFOMAX]);
        expect(readsRun()).toEqual([]);
    });

    it.each([
        ['끔(CHAT_TOOL_APPROVAL_SEARCH_RESULT_POSTTAINT=false) — 오염 전 결과만 근거(#2298)', () => { post.ENABLED = false; }],
        ['읽는 수 상한 0 — 오염 뒤 결과 읽기는 늘 묻는다', () => { post.MAX_READS = 0; }],
        ['범위 판정을 끔 — 규칙이 결과가 가리키는 곳을 보지 않았다', () => { query.SCOPE_CHECK = false; }],
        ['모양 판정을 끔', () => { query.SHAPE_CHECK = false; }],
    ])('%s: 오염 뒤 결과 주소는 묻고, 오염 전 결과 주소는 그대로 묻지 않는다', async (_label, off) => {
        off();
        const { pendings, run, liveSearches } = setup();
        await liveSearches();
        await run([read('r1', EINFOMAX), read('r2', FIRST)]);
        expect(asked(pendings)).toEqual([EINFOMAX]);
        expect(readsRun()).toEqual([FIRST]);
    });

    it('길이·낱말·횟수 상한을 꺼도(0) 규칙을 통과한 오염 뒤 검색의 결과는 근거다', async () => {
        Object.assign(query, { MAX_CHARS: 0, MAX_WORDS: 0, MAX_CALLS: 0 });
        const { pendings, run, liveSearches } = setup();
        await liveSearches();
        await run([read('r1', EINFOMAX)]);
        expect(pendings).toHaveLength(0);
    });
});
