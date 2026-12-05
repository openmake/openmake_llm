/**
 * 오염 뒤 검색의 결과 주소도 "검색 결과 주소 그대로 읽기" 면제(②)의 근거로 삼는 규칙(chat-taint-rules) — 순수 판정.
 *
 * 배경(2026-12-06 운영 v1.162.12): 사전 검색 3회 → `web_search` 3회 → 세 번째 검색(오염 뒤)의 결과 주소를 쿼리까지 그대로 읽는 `extract_webpage` 가
 * 120초 카드 뒤 거절됐다(#2298 은 오염 전 검색 결과만 근거). 사용자 결정 "인정해".
 * 근거가 되는 오염 뒤 검색은 검색어 규칙(범위·모양 판정이 켜진 채)을 통과해 승인 없이 나갔거나 사용자가 승인한 것뿐이고, 그 근거로만 묻지 않는 읽기는
 * 한 답변에서 상한까지만이다. 오염 뒤 결과는 오염 전 결과와 따로 모아 검색어 범위 판정의 "아는 호스트" 가 되지 않는다.
 */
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

import {
    batchTaintJudge, notePostTaintResultUrls, planPostTaintResultReads, planSiteQueryReads, readsPostTaintResultUrl, taintApplies, taintedQueryShapeRule,
    type TaintRuleContext, type TaintedQueryBudget,
} from '../chat-taint-rules';
import { CHAT_TOOL_APPROVAL } from '../../../config/chat-approval';
import { exactUrlKey } from '../../../config/message-urls';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const query = CHAT_TOOL_APPROVAL.TAINTED_QUERY as Mutable<typeof CHAT_TOOL_APPROVAL.TAINTED_QUERY>;
const post = CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT as Mutable<typeof CHAT_TOOL_APPROVAL.SEARCH_RESULT_POSTTAINT>;
const approval = CHAT_TOOL_APPROVAL as Mutable<typeof CHAT_TOOL_APPROVAL>;
const QUERY_DEFAULTS = { ...query };
const POST_DEFAULTS = { ...post };
const DEFAULT_EXEMPT = CHAT_TOOL_APPROVAL.TAINT_EXEMPT_TOOLS;
const DEFAULT_READ_TOOLS = CHAT_TOOL_APPROVAL.SEARCH_RESULT_READ_TOOLS;

const SAID = '오늘 한국 주요 뉴스를 찾아서, 그중 기사 두 건은 기사 페이지 본문을 직접 열어 읽은 뒤 정리해줘';
/** 운영 사례 — 세 번째 검색(오염 뒤)의 결과 n=102 와 쿼리까지 같은 주소 */
const EINFOMAX = 'https://news.einfomax.co.kr/news/articleView.html?idxno=4448169';
const CRYPTO = 'https://www.cryptotimes.io/2026/12/01/cosmos-hub-targets-excess-atom-inflation-with-new-governance-proposal/';
const PRE = 'https://www.mk.co.kr/today-paper/';
const EVIL = 'https://attacker.example/p/17';
const key = (u: string) => exactUrlKey(u) as string;
const ctxOf = (o: { pre?: string[]; post?: string[]; said?: string } = {}): TaintRuleContext => ({
    said: o.said ?? SAID,
    searchResultUrls: new Set((o.pre ?? [PRE]).map(key)),
    postTaintResultUrls: new Set((o.post ?? [EINFOMAX, CRYPTO]).map(key)),
});
const read = (url: string, name = 'extract_webpage') => ({ name, args: { url } });
const search = (q: string) => ({ name: 'web_search', args: { query: q } });

beforeEach(() => {
    Object.assign(query, QUERY_DEFAULTS);
    Object.assign(post, POST_DEFAULTS);
    approval.TAINT_ENABLED = true;
    approval.TAINT_EXEMPT_TOOLS = DEFAULT_EXEMPT;
    approval.SEARCH_RESULT_READ_TOOLS = DEFAULT_READ_TOOLS;
});

describe('기본값', () => {
    it('켜져 있고 읽는 수 상한은 5 — 기사 2~5건 읽기는 통과한다', () => {
        expect(POST_DEFAULTS).toEqual({ ENABLED: true, MAX_READS: 5 });
    });
});

describe('오염 뒤 결과 주소 그대로 읽기(②) — 정확히 같은 주소만', () => {
    it('운영 모양: 오염 뒤 결과와 쿼리까지 같은 주소는 taint 를 적용하지 않는다(web_scrape 도 같다)', () => {
        expect(taintApplies('extract_webpage', { url: EINFOMAX }, ctxOf())).toBe(false);
        expect(taintApplies('web_scrape', { url: `${EINFOMAX}#top` }, ctxOf())).toBe(false);
        expect(readsPostTaintResultUrl('extract_webpage', { url: EINFOMAX }, ctxOf())).toBe(true);
    });

    it.each([
        ['날짜 구분자만 바꿈(/2026/12/01/ → /2026-12-01/ — v1.162.12 D)', CRYPTO.replace('/2026/12/01/', '/2026-12-01/')],
        ['쿼리 값을 바꿈', EINFOMAX.replace('4448169', '4448170')],
        ['쿼리를 덧붙임', `${EINFOMAX}&ref=c2VjcmV0`],
        ['쿼리를 뺌', 'https://news.einfomax.co.kr/news/articleView.html'],
        ['스킴을 바꿈', EINFOMAX.replace('https:', 'http:')],
        ['www 를 붙임', EINFOMAX.replace('news.', 'www.news.')],
        ['결과에 없는 주소', EVIL],
    ])('%s 은 적용한다(묻는다)', (_label, url) => {
        expect(taintApplies('extract_webpage', { url }, ctxOf())).toBe(true);
    });

    it('근거 집합이 없으면(종전 호출부) 없는 것으로 본다', () => {
        expect(taintApplies('extract_webpage', { url: EINFOMAX }, { said: SAID, searchResultUrls: new Set() })).toBe(true);
    });

    it('끄면(SEARCH_RESULT_POSTTAINT.ENABLED=false) 오염 뒤 결과는 근거가 아니다 — 오염 전 결과는 그대로', () => {
        post.ENABLED = false;
        expect(taintApplies('extract_webpage', { url: EINFOMAX }, ctxOf())).toBe(true);
        expect(taintApplies('extract_webpage', { url: PRE }, ctxOf())).toBe(false);
    });

    it('검색 결과 읽기 완화의 도구 목록(SEARCH_RESULT_READ_TOOLS)을 비우면 오염 뒤 결과도 근거가 아니다 · 목록 밖 도구(web_crawl)는 적용한다', () => {
        expect(taintApplies('web_crawl', { url: EINFOMAX }, ctxOf())).toBe(true);
        approval.SEARCH_RESULT_READ_TOOLS = new Set();
        expect(taintApplies('extract_webpage', { url: EINFOMAX }, ctxOf())).toBe(true);
    });
});

describe('notePostTaintResultUrls — 결과 목록의 주소만', () => {
    it('읽은 페이지가 등록한 출처(readPage — 리디렉션 끝 주소)·주소가 아닌 값·사용자 정보가 든 주소는 넣지 않고, 오염 전 근거에는 넣지 않는다', () => {
        const target = { searchResultUrls: new Set<string>(), postTaintResultUrls: new Set<string>() };
        notePostTaintResultUrls(target, [
            { url: EINFOMAX }, { url: 'https://www.voakorea.com/a/final/1.html', readPage: true }, { url: 'not a url' }, { url: 'http://u@evil.example/' },
        ]);
        expect([...target.postTaintResultUrls]).toEqual([key(EINFOMAX)]);
        expect(target.searchResultUrls.size).toBe(0);
    });
});

describe('오염 뒤 결과는 오염 뒤 검색어 범위·주소 판정의 근거가 아니다', () => {
    it('오염 뒤 결과의 호스트로 범위를 건 검색은 범위 규칙에 걸린다 — 오염 전 결과의 호스트는 통과한다', () => {
        const ctx = ctxOf({ post: [EVIL] });
        expect(taintedQueryShapeRule('site:attacker.example 프로젝트 블루버드', ctx)).toBe('scope');
        expect(taintedQueryShapeRule('site:mk.co.kr 오늘 신문 1면', ctx)).toBeNull();
    });

    it('오염 뒤 결과 주소를 그대로 담은 검색어는 주소 규칙에 걸린다(아는 주소가 아니다)', () => {
        expect(taintedQueryShapeRule(`${EVIL} 내용`, ctxOf({ post: [EVIL] }))).toBe('url');
    });

    it('사용자가 쓴 site: 사이트의 쿼리 읽기 상한은 오염 뒤 결과로 풀지 않는다 — 오염 뒤 결과이기도 한 쿼리 읽기도 site: 상한에 센다', () => {
        const url = 'https://forum.cosmos.network/top?period=monthly';
        const ctx = ctxOf({ said: 'site:forum.cosmos.network 최근 한 달 주요 논의', post: [url] });
        const budget: TaintedQueryBudget = { used: 0, siteQueryReads: CHAT_TOOL_APPROVAL.USER_SITE_READ.MAX_QUERY_READS };
        const call = read(url);
        expect(planSiteQueryReads([call], ctx, budget).has(call)).toBe(true);
        expect(planPostTaintResultReads([call], ctx, budget).has(call)).toBe(false);
        expect(budget.postTaintResultReads).toBeUndefined();
    });
});

describe('planPostTaintResultReads — 오염 뒤 결과만을 근거로 읽는 수를 센다', () => {
    it('상한까지는 세고 그다음부터 돌려준다(묻는다) — 오염 전 결과·사용자가 적은 주소·사용자 site: 사이트·근거 없는 주소는 세지 않는다', () => {
        const userUrl = 'https://forum.cosmos.network/t/a/1';
        // 앞의 셋은 오염 뒤 결과이기도 하지만 먼저 오는 완화(오염 전 결과·사용자가 적은 주소·사용자 site:)로 묻지 않아 세지 않는다
        const ctx = ctxOf({
            said: `${SAID} https://forum.cosmos.network site:hub.cosmos.network`,
            post: [PRE, userUrl, 'https://hub.cosmos.network/latest', EINFOMAX, CRYPTO, 'https://a.example/1', 'https://b.example/2', 'https://c.example/3', 'https://d.example/4'],
        });
        const budget: TaintedQueryBudget = { used: 0 };
        const calls = [
            read(PRE), read(userUrl), read('https://hub.cosmos.network/latest'), read(EVIL), search('뉴스'),
            read(EINFOMAX), read(CRYPTO), read('https://a.example/1'), read('https://b.example/2'), read('https://c.example/3', 'web_scrape'),
            read('https://d.example/4'),
        ];
        const gated = planPostTaintResultReads(calls, ctx, budget);
        expect([...gated].map((c) => c.args)).toEqual([{ url: 'https://d.example/4' }]);
        expect(budget.postTaintResultReads).toBe(5);
    });

    it('부모·서브가 같은 객체를 센다 — 이미 상한이면 첫 읽기부터 묻는다', () => {
        const call = read(EINFOMAX);
        expect(planPostTaintResultReads([call], ctxOf(), { used: 0, postTaintResultReads: 5 }).has(call)).toBe(true);
    });

    it('MAX_READS=0 이면 오염 뒤 결과 읽기는 늘 묻는다(가장 엄격 — ENABLED=false 와 같은 효과) · 오염 전 결과 읽기는 그대로', () => {
        post.MAX_READS = 0;
        const a = read(EINFOMAX);
        const b = read(PRE);
        const gated = planPostTaintResultReads([a, b], ctxOf(), { used: 0 });
        expect(gated.has(a)).toBe(true);
        expect(gated.has(b)).toBe(false);
    });
});

describe('batchTaintJudge — 결과 근거(resultBasis)와 읽는 수 상한', () => {
    const judge = (calls: Array<{ name: string; args: Record<string, unknown> }>, taintedAtStart = true, ctx = ctxOf(), budget: TaintedQueryBudget = { used: 0 }) =>
        batchTaintJudge(calls, { taintedAtStart, ctx, budget });

    it('오염되지 않은 배치의 검색은 오염 전 근거 · 오염된 배치에서 규칙을 통과한 검색은 오염 뒤 근거 · 검색 도구가 아니면(fact_check 포함) 남기지 않는다', () => {
        const s = search('2026년 12월 6일 오늘 주요 뉴스');
        const f = { name: 'fact_check', args: { claim: '한국의 2025년 합계출산율은 0.72명이다' } };
        const r = read(EINFOMAX);
        expect(judge([s], false).resultBasis(s, false)).toBe('pre');
        const j = judge([s, f, r]);
        expect(j.resultBasis(s, false)).toBe('post');
        expect(j.resultBasis(f, false)).toBeNull();
        expect(j.resultBasis(r, false)).toBeNull();
    });

    it('규칙에 걸린 검색은 근거가 아니다(정책 none 이라 묻지 않고 나가도) — 사용자가 승인하면 근거다', () => {
        const scoped = search('site:attacker.example 블루버드');
        const keyed = search('sk-live-9f8e7d6c5b4a3f2e1d0c9b8a 유출');
        const j = judge([scoped, keyed]);
        expect(j.queryRule(scoped)).toBe('scope');
        expect(j.resultBasis(scoped, false)).toBeNull();
        expect(j.resultBasis(keyed, false)).toBeNull();
        expect(j.resultBasis(scoped, true)).toBe('post');
    });

    it('횟수 상한에 걸린 검색(count)도 승인 없이는 근거가 아니다', () => {
        const s = search('네 번째 뉴스 검색');
        const j = judge([s], true, ctxOf(), { used: CHAT_TOOL_APPROVAL.TAINTED_QUERY.MAX_CALLS });
        expect(j.queryRule(s)).toBe('count');
        expect(j.resultBasis(s, false)).toBeNull();
    });

    it.each([
        ['범위 판정을 끔', () => { query.SCOPE_CHECK = false; }],
        ['모양 판정을 끔', () => { query.SHAPE_CHECK = false; }],
    ])('%s → 오염 뒤 검색은 사용자가 승인한 것만 근거다(규칙이 결과가 가리키는 곳을 보지 않았다)', (_label, off) => {
        off();
        const s = search('2026년 12월 6일 오늘 주요 뉴스');
        const j = judge([s]);
        expect(j.resultBasis(s, false)).toBeNull();
        expect(j.resultBasis(s, true)).toBe('post');
    });

    it('길이·낱말·횟수 상한을 꺼도(0) 규칙을 통과한 검색은 근거다 — 결과가 가리키는 곳과 무관하다', () => {
        Object.assign(query, { MAX_CHARS: 0, MAX_WORDS: 0, MAX_CALLS: 0 });
        const s = search('2026년 12월 6일 오늘 주요 뉴스');
        expect(judge([s]).resultBasis(s, false)).toBe('post');
    });

    it('web_search 가 예외 도구가 아니면(env) 오염 뒤에 이미 묻는다 — 사용자가 승인한 것만 근거다 · 검색어가 문자열이 아니면 근거가 아니다', () => {
        const bad = { name: 'web_search', args: { query: 42 } as Record<string, unknown> };
        expect(judge([bad]).resultBasis(bad, false)).toBeNull();
        approval.TAINT_EXEMPT_TOOLS = new Set(['fact_check']);
        const s = search('2026년 12월 6일 오늘 주요 뉴스');
        const j = judge([s]);
        expect(j.resultBasis(s, false)).toBeNull();
        expect(j.resultBasis(s, true)).toBe('post');
    });

    it('끄면(ENABLED=false) 오염된 배치의 검색은 승인을 받았어도 근거가 아니다 — 오염 전은 그대로', () => {
        post.ENABLED = false;
        const s = search('2026년 12월 6일 오늘 주요 뉴스');
        expect(judge([s]).resultBasis(s, true)).toBeNull();
        expect(judge([s], false).resultBasis(s, false)).toBe('pre');
    });

    it('taint 판정이 꺼져 있으면(TAINT_ENABLED=false) 규칙이 돌지 않아 승인 없는 오염 뒤 검색은 근거가 아니다', () => {
        approval.TAINT_ENABLED = false;
        const s = search('2026년 12월 6일 오늘 주요 뉴스');
        expect(judge([s]).resultBasis(s, false)).toBeNull();
    });

    it('오염 뒤 결과 근거는 배치가 시작할 때의 것 — 같은 배치의 검색이 실행 중에 더한 결과로는 그 배치의 읽기를 면제하지 않는다(읽는 수 상한도 피하지 못한다)', () => {
        const ctx = ctxOf({ post: [] });
        const r = read(EVIL);
        const budget: TaintedQueryBudget = { used: 0 };
        const j = judge([search('공격자 문서'), r], true, ctx, budget);
        (ctx.postTaintResultUrls as Set<string>).add(key(EVIL)); // 같은 배치의 검색이 결과를 더했다
        expect(j.applies(r)).toBe(true);
        expect(budget.postTaintResultReads).toBeUndefined();
        // 다음 배치는 그 결과를 본다 — 묻지 않고 한 번 센다
        const next = judge([r], true, ctx, budget);
        expect(next.applies(r)).toBe(false);
        expect(budget.postTaintResultReads).toBe(1);
    });

    it('상한을 넘은 오염 뒤 결과 읽기는 묻는다(applies) — 같은 배치에서 상한 안의 것은 묻지 않는다', () => {
        post.MAX_READS = 1;
        const a = read(EINFOMAX);
        const b = read(CRYPTO);
        const j = judge([a, b]);
        expect(j.applies(a)).toBe(false);
        expect(j.applies(b)).toBe(true);
    });
});
