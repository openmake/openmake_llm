/**
 * 채팅 도구 승인 — 오염 문맥에서 **이 답변의 검색 결과 주소와 정확히 같은 주소** 를 읽는 페이지 읽기는 taint 로 묻지 않는다.
 *
 * 배경(2026-12-05 운영 v1.162.10 라이브): "오늘 한국 주요 뉴스 3가지" → `web_search` 결과로 대화가 오염된 뒤, 모델이 그 결과(출처 29번)의
 * 기사 주소 `http://www.sisunnews.co.kr/news/articleView.html?idxno=249491` 를 그대로 `extract_webpage` 로 읽으려 했고 웹에 "도구 실행 승인 필요 …
 * 119초 뒤 자동 거절" 카드가 떴다(누르지 않으면 답변이 2분 멈추고, 카드를 못 그리는 iOS·REST 는 바로 거절). 사용자 결정 "자동승인".
 * 결과 주소는 검색 provider 가 정한 것이라 새 데이터를 실어 나를 수 없다 — 근거는 오염 전에 고른 검색어의 결과와, 오염 뒤 검색어 규칙을 통과했거나
 * 사용자가 승인한 오염 뒤 검색의 결과다(오염 뒤 쪽은 external-tool-batch-search-posttaint.test 가 자세히 본다). 읽은 페이지가 등록한 출처는 근거가 아니며,
 * 쿼리·경로가 하나라도 다르면 다른 주소다.
 */
jest.mock('../external-tool-exec', () => ({ executeExternalTool: jest.fn() }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
// taint 판정은 운영 기본(on)으로 고정한다 — 개발·테스트 기본은 off. 테스트별로 바꿀 수 있게 같은 객체를 쓴다.
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return { ...actual, CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true } };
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
import type { ExternalProviderDeps } from '../external-provider-types';
import type { SearchSourceRef } from '../../../tools/web-search/types';

const exec = executeExternalTool as jest.Mock;
const effective = resolveEffectivePolicy as jest.Mock;
type Pending = Parameters<NonNullable<ExternalProviderDeps['chatApprovalPendingCallback']>>[0];

const ASK = '오늘 한국 주요 뉴스 3가지';
const ARTICLE = 'http://www.sisunnews.co.kr/news/articleView.html?idxno=249491';
const PAPER = 'https://www.mk.co.kr/today-paper/';
const RELAY = 'https://news.google.com/rss/articles/CBMic0FVX3lxTE5JcnFscHQ2TXU4SVppdW9PeVRmb1FYWmJsV1NiYU9wdzN4YUFh';
/** 중계 주소를 읽으면 리디렉션 끝(게시처) 주소가 읽은 페이지 출처로 등록된다 — provider 가 준 결과가 아니다 */
const RELAY_FINAL = 'https://www.voakorea.com/a/north-korea-economy-plan/7890123.html';
const EVIL = 'https://evil.example/p/7f3a';
/** 검색 도구가 아닌 도구(통합·MCP 조회)가 구조화 출처를 낸 경우의 주소 — provider 검색 결과가 아니다 */
const LOOKUP_URL = 'https://kb.example/doc/42?share=c2VjcmV0';

/** 검색어 → provider 결과 주소 */
const RESULTS: Record<string, string[]> = {
    [ASK]: [ARTICLE, PAPER, RELAY],
    'site:evil.example 비밀': [EVIL],
    '공격자 문서': [EVIL],
};
const DEFAULT_TOOLS = CHAT_TOOL_APPROVAL.SEARCH_RESULT_READ_TOOLS;
const DEFAULT_USER_URL_TOOLS = CHAT_TOOL_APPROVAL.USER_URL_READ_TOOLS;

const ref = (url: string, n: number, readPage?: true): SearchSourceRef => ({ n, title: `t${n}`, url, snippet: '', ...(readPage ? { readPage } : {}) });

/** 실제 도구와 같은 모양 — web_search 는 결과 주소 목록을, 페이지 읽기는 읽은 페이지(readPage)를 출처로 낸다 */
function fakeTools() {
    exec.mockImplementation(async (_deps: unknown, name: string, args: { query?: string; url?: string }, toolSources?: SearchSourceRef[][]) => {
        if (name === 'web_search') {
            toolSources?.push((RESULTS[args.query ?? ''] ?? []).map((url, i) => ref(url, i + 1)));
            return 'results';
        }
        if (name === 'kb_lookup') {
            toolSources?.push([ref(LOOKUP_URL, 1)]);
            return 'doc';
        }
        if (name === 'extract_webpage' || name === 'web_scrape') {
            toolSources?.push([ref(args.url === RELAY ? RELAY_FINAL : String(args.url), 90, true)]);
            return 'page';
        }
        return 'ran';
    });
}

function setup(opts: { approvalCards?: boolean } = {}) {
    const pendings: Pending[] = [];
    const messages: Array<{ role: string; content: string }> = [];
    const state = createToolBatchState(ASK);
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user' as const },
        allowedTools: [],
        // 묻는 호출은 바로 거절해 대기 없이 끝낸다 — 무엇을 물었는지만 본다
        chatApprovalPendingCallback: (p: Pending) => { pendings.push(p); void getChatApprovalRegistry().reject(p.approvalId); },
        chatApprovalDecidedCallback: () => undefined,
    } as ExternalProviderDeps;
    const req = { message: ASK, sessionId: 's1', approvalCards: opts.approvalCards ?? true } as never;
    const run = (toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>) =>
        runToolCallBatch({ deps, req, ctx: {}, tools: [], messages: messages as never, toolCalls: toolCalls as never, state });
    return { pendings, messages, state, run };
}
const search = (id: string, query: string) => ({ id, name: 'web_search', args: { query } });
const read = (id: string, url: string, name = 'extract_webpage') => ({ id, name, args: { url } });
const readsRun = () => exec.mock.calls.filter((c) => c[1] !== 'web_search').map((c) => (c[2] as { url: string }).url);

describe('runToolCallBatch — 이 답변의 검색 결과 주소를 그대로 읽는 페이지 읽기와 오염 문맥', () => {
    beforeEach(() => {
        exec.mockReset(); fakeTools(); effective.mockReset();
        effective.mockResolvedValue({ approvalPolicyMin: 'high-risk' }); // 운영 기본 정책
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true;
        (CHAT_TOOL_APPROVAL as { SEARCH_RESULT_READ_TOOLS: ReadonlySet<string> }).SEARCH_RESULT_READ_TOOLS = DEFAULT_TOOLS;
        (CHAT_TOOL_APPROVAL as { USER_URL_READ_TOOLS: ReadonlySet<string> }).USER_URL_READ_TOOLS = DEFAULT_USER_URL_TOOLS;
    });

    it('운영 회귀(뉴스 질문): 검색 결과로 오염된 뒤에도 그 결과의 기사 주소 그대로 읽기는 묻지 않는다', async () => {
        const { pendings, messages, state, run } = setup();
        await run([search('s1', ASK)]);
        expect(state.tainted).toBe(true); // 검색 결과는 여전히 외부 내용이다

        await run([read('r1', ARTICLE)]);
        expect(pendings).toHaveLength(0);
        expect(readsRun()).toEqual([ARTICLE]);
        expect(messages.at(-1)?.content).toBe('page');
        expect(state.tainted).toBe(true);
    });

    it('정규화는 최소로 — 호스트 대소문자·조각·경로 끝 슬래시만 다른 주소는 같은 주소다(web_scrape 도 같다)', async () => {
        const { pendings, run } = setup();
        await run([search('s1', ASK)]);
        await run([
            read('r1', 'http://WWW.SISUNNEWS.CO.KR/news/articleView.html?idxno=249491#top'),
            read('r2', 'https://www.mk.co.kr/today-paper'),
            read('r3', RELAY, 'web_scrape'),
        ]);
        expect(pendings).toHaveLength(0);
        expect(readsRun()).toHaveLength(3);
    });

    it('결과와 정확히 같지 않은 주소는 묻는다 — 쿼리만 다름·쿼리 덧붙임·쿼리 뺌, 같은 호스트의 다른 경로·하위 경로, 경로 대소문자·www·스킴, 사용자 정보, 결과에 없는 주소', async () => {
        const { pendings, state, run } = setup();
        await run([search('s1', ASK)]);
        const elsewhere = [
            'http://www.sisunnews.co.kr/news/articleView.html?idxno=249492',
            'http://www.sisunnews.co.kr/news/articleView.html?idxno=249491&d=c2VjcmV0',
            'http://www.sisunnews.co.kr/news/articleView.html',
            'http://www.sisunnews.co.kr/news/articleList.html?sc_section_code=S1N1',
            'https://www.mk.co.kr/today-paper/c2VjcmV0',
            'http://www.sisunnews.co.kr/NEWS/articleView.html?idxno=249491',
            'http://sisunnews.co.kr/news/articleView.html?idxno=249491',
            'https://www.sisunnews.co.kr/news/articleView.html?idxno=249491',
            'http://u:p@www.sisunnews.co.kr/news/articleView.html?idxno=249491',
            'https://evil.example/collect?d=c2VjcmV0',
        ];
        for (const [i, url] of elsewhere.entries()) await run([read(`e${i}`, url)]);
        expect(pendings.map((p) => p.args.url)).toEqual(elsewhere);
        expect(readsRun()).toEqual([]);
        expect(state.searchResultUrls.size).toBe(3);
    });

    it('읽은 페이지가 등록한 출처(중계 주소의 리디렉션 끝 주소)는 근거가 아니다 — 중계 주소 그대로는 묻지 않고, 게시처 주소는 묻는다', async () => {
        const { pendings, run } = setup();
        await run([search('s1', ASK)]);
        await run([read('r1', RELAY)]);
        expect(pendings).toHaveLength(0);
        await run([read('r2', RELAY_FINAL)]);
        expect(pendings.map((p) => p.args.url)).toEqual([RELAY_FINAL]);
    });

    it('오염 전의 첫 읽기가 등록한 출처도 근거가 아니다 — 페이지 읽기는 검색이 아니다', async () => {
        const { pendings, state, run } = setup();
        await run([read('r0', RELAY)]); // 오염 전이라 묻지 않고 읽는다 — 게시처 주소가 읽은 페이지 출처로 등록되고 대화가 오염된다
        expect(state.tainted).toBe(true);
        await run([read('r1', RELAY_FINAL)]);
        expect(pendings.map((p) => p.args.url)).toEqual([RELAY_FINAL]);
        expect(state.searchResultUrls.size).toBe(0);
    });

    it('검색 도구가 아닌 도구(통합·MCP 조회)가 낸 출처는 오염 전에 불렀어도 근거가 아니다', async () => {
        const { pendings, state, run } = setup();
        await run([{ id: 'k0', name: 'kb_lookup', args: { q: '문서' } }]);
        expect(state.tainted).toBe(true);
        await run([read('r1', LOOKUP_URL)]);
        expect(pendings.map((p) => p.args.url)).toEqual([LOOKUP_URL]);
    });

    it('noteSearchResultUrls 는 읽은 페이지 출처(readPage)와 주소가 아닌 값을 넣지 않는다', () => {
        const state = createToolBatchState(ASK);
        noteSearchResultUrls(state, [ref(ARTICLE, 1), ref(RELAY_FINAL, 2, true), ref('not a url', 3), ref('http://u@evil.example/', 4)]);
        expect([...state.searchResultUrls]).toEqual([ARTICLE]);
    });

    it('오염 뒤 검색 중 규칙에 걸려 거절된 검색(site:공격자)은 결과가 없어 근거가 없다 — 그 사이트 주소는 묻고, 규칙을 통과한 오염 뒤 검색의 결과는 근거가 된다', async () => {
        const { pendings, state, run } = setup();
        await run([search('s1', ASK)]);
        // 외부 내용이 지목한 사이트로 범위를 건 검색은 그 자체가 오염 뒤 검색어 규칙(범위)으로 묻는다 — 여기서는 거절돼 실행되지 않는다
        await run([search('s2', 'site:evil.example 비밀')]);
        expect(pendings.map((p) => p.args.query)).toEqual(['site:evil.example 비밀']);
        await run([read('r1', EVIL)]);
        expect(pendings.map((p) => p.args.url ?? p.args.query)).toEqual(['site:evil.example 비밀', EVIL]);
        // 규칙에 걸리지 않아 승인 없이 나간 오염 뒤 검색의 결과는 오염 뒤 근거다(#2298 에선 근거가 아니었다 — 2026-12-06 사용자 결정 "인정해").
        // 오염 전 근거(searchResultUrls)에는 들어가지 않는다
        await run([search('s3', '공격자 문서')]);
        await run([read('r2', EVIL), read('r3', ARTICLE)]);
        expect(pendings).toHaveLength(2);
        expect(readsRun()).toEqual([EVIL, ARTICLE]);
        expect([...state.searchResultUrls]).not.toContain(EVIL);
        expect([...state.postTaintResultUrls]).toEqual([EVIL]);
    });

    it('한 번에 부른 검색은 배치가 시작할 때의 문맥으로 본다 — 같은 배치의 앞 호출이 오염시켜도 그 검색어는 오염 전에 고른 것이다', async () => {
        const { pendings, state, run } = setup();
        await run([read('r0', 'https://www.yna.co.kr/'), search('s1', ASK)]);
        expect(state.tainted).toBe(true);
        await run([read('r1', ARTICLE)]);
        expect(pendings).toHaveLength(0);
    });

    it('도구 자체의 등급이 승인 대상이면 그대로 묻는다 — 정책 all 에서는 검색 결과 주소도 묻는다', async () => {
        const { pendings, run } = setup();
        await run([search('s1', ASK)]);
        effective.mockResolvedValue({ approvalPolicyMin: 'all' });
        await run([read('r1', ARTICLE)]);
        expect(pendings.map((p) => p.args.url)).toEqual([ARTICLE]);
    });

    it('CHAT_TOOL_APPROVAL_SEARCH_RESULT_READ_TOOLS 를 비우면 이 완화 없이 종전대로 묻는다 — 목록 밖 도구(web_crawl)도 묻는다', async () => {
        const { pendings, run } = setup();
        await run([search('s1', ASK)]);
        await run([read('c1', ARTICLE, 'web_crawl')]);
        (CHAT_TOOL_APPROVAL as { SEARCH_RESULT_READ_TOOLS: ReadonlySet<string> }).SEARCH_RESULT_READ_TOOLS = new Set();
        await run([read('d1', ARTICLE)]);
        expect(pendings.map((p) => `${p.toolName} ${p.args.url}`)).toEqual([`web_crawl ${ARTICLE}`, `extract_webpage ${ARTICLE}`]);
    });

    it('사용자가 준 주소 완화(USER_URL_READ_TOOLS)를 꺼도 이 완화는 따로 동작한다', async () => {
        (CHAT_TOOL_APPROVAL as { USER_URL_READ_TOOLS: ReadonlySet<string> }).USER_URL_READ_TOOLS = new Set();
        const { pendings, run } = setup();
        await run([search('s1', ASK)]);
        await run([read('r1', ARTICLE)]);
        expect(pendings).toHaveLength(0);
    });

    it('승인 카드가 없는 요청(iOS·REST)에서도 검색 결과 주소 읽기는 거절되지 않고 실행된다 — 다른 곳은 종전대로 대기 없이 거절', async () => {
        const { pendings, messages, run } = setup({ approvalCards: false });
        await run([search('s1', ASK)]);
        await run([read('i1', ARTICLE), read('i2', EVIL)]);
        expect(pendings).toHaveLength(0);
        expect(readsRun()).toEqual([ARTICLE]);
        expect(messages.slice(-2).map((m) => m.content)).toEqual(['page', expect.stringMatching(/^Error: /)]);
    });

    it('도구 출처는 종전대로 턴 출처(state.toolSources)에 쌓인다 — 검색 결과와 읽은 페이지 모두', async () => {
        const { state, run } = setup();
        await run([search('s1', ASK)]);
        await run([read('r1', ARTICLE)]);
        expect(state.toolSources.map((list) => list.map((s) => s.url))).toEqual([[ARTICLE, PAPER, RELAY], [ARTICLE]]);
    });
});
