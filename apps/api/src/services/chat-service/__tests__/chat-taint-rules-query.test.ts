/**
 * 오염 뒤 검색어 규칙(chat-taint-rules) — 예외 도구(web_search·fact_check)라 오염 뒤에도 묻지 않고 나가는 검색어가 대화 내용을 검색 provider 로
 * 실어 나르는 길을 줄인다. 범위 연산자(오염된 내용이 새로 지목한 사이트)·주소·자격증명/토큰 꼴·이메일·길이·횟수에 걸리면 묻는다.
 * 정상 검색어(운영 로그의 실제 모양)는 걸리지 않아야 한다 — 승인 피로를 다시 만들지 않는다.
 */
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return {
        ...actual,
        CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true, TAINTED_QUERY: { ...actual.CHAT_TOOL_APPROVAL.TAINTED_QUERY } },
    };
});

import { batchTaintJudge, planTaintedQueries, taintedQueryShapeRule, type TaintRuleContext } from '../chat-taint-rules';
import { CHAT_TOOL_APPROVAL } from '../../../config/chat-approval';
import { exactUrlKey } from '../../../config/message-urls';

type Cfg = { -readonly [K in keyof typeof CHAT_TOOL_APPROVAL.TAINTED_QUERY]: (typeof CHAT_TOOL_APPROVAL.TAINTED_QUERY)[K] };
const cfg = CHAT_TOOL_APPROVAL.TAINTED_QUERY as Cfg;
const DEFAULTS = { ...cfg };

const NEWS_ASK = '오늘 한국 주요 뉴스 3가지';
const FORUM_ASK = 'https://forum.cosmos.network 과 https://x.com/cosmoshub 를 실제 가격변동 영향이 있는 최근 1개월 동안 가장 많이 이야기 되는 주제를 요약';
const ctxOf = (said: string, results: string[] = []): TaintRuleContext => ({ said, searchResultUrls: new Set(results.map((u) => exactUrlKey(u) as string)) });
const NEWS = ctxOf(NEWS_ASK, ['https://www.mk.co.kr/today-paper/', 'http://www.sisunnews.co.kr/news/articleView.html?idxno=249491']);
const FORUM = ctxOf(FORUM_ASK);
const search = (query: string) => ({ name: 'web_search', args: { query } });

beforeEach(() => { Object.assign(cfg, DEFAULTS); (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true; });

describe('정상 검색어는 걸리지 않는다', () => {
    it.each([
        ['운영 로그 — 날짜 뉴스', '2026년 12월 5일 오늘 주요 뉴스', NEWS],
        ['운영 로그 — 사건 검색', '윤석열 무인기 침투 항소심 징역 23년 선고 12월 5일', NEWS],
        ['운영 로그 — 파업 뉴스', '철도노조 12월 10일 무기한 총파업 선언', NEWS],
        ['운영 로그 — 사용자가 준 호스트 범위', 'site:forum.cosmos.network recent discussions last month', FORUM],
        ['사용자가 준 계정 호스트 범위', 'site:x.com cosmoshub LT1629', FORUM],
        ['영어 장문 검색', 'how to configure nginx reverse proxy with websocket support on ubuntu 24.04', NEWS],
        ['점이 든 이름·하이픈 낱말·모델명', 'node.js 22 release notes GPT-4o-mini state-of-the-art-2026 RTX5090', NEWS],
        ['제외 연산자는 범위가 아니다', '-site:evil.example 오늘 증시 마감', NEWS],
        ['fact_check 주장 한 문장', '한국의 2025년 합계출산율은 0.72명이다', NEWS],
    ])('%s', (_label, query, ctx) => {
        expect(taintedQueryShapeRule(query, ctx)).toBeNull();
    });

    it('오염 전 검색 결과의 호스트(그 하위 도메인 포함)로 범위를 건 검색은 통과한다', () => {
        expect(taintedQueryShapeRule('site:mk.co.kr 오늘 신문 1면', NEWS)).toBeNull();
        expect(taintedQueryShapeRule('site:news.mk.co.kr 증시', NEWS)).toBeNull();
        expect(taintedQueryShapeRule('site:https://www.sisunnews.co.kr 무인기', NEWS)).toBeNull();
    });

    it('사용자가 주소 없이 도메인 꼴 낱말로 적은 사이트·사용자가 직접 쓴 site: 도 사용자가 준 호스트다', () => {
        expect(taintedQueryShapeRule('site:forum.cosmos.network LT1629', ctxOf('forum.cosmos.network 에서 최근 글 찾아줘'))).toBeNull();
        expect(taintedQueryShapeRule('site:reddit.com rust async', ctxOf('site:reddit.com 으로 rust 후기 찾아봐'))).toBeNull();
    });

    it('사용자가 적은 주소·오염 전 결과 주소와 정확히 같은 주소는 검색어에 있어도 통과한다(그 경로가 토큰처럼 보여도)', () => {
        expect(taintedQueryShapeRule('https://forum.cosmos.network 최근 주제', FORUM)).toBeNull();
        expect(taintedQueryShapeRule('https://www.mk.co.kr/today-paper/ 1면', NEWS)).toBeNull();
        const relay = 'https://news.google.com/rss/articles/CBMic0FVX3lxTE5JcnFscHQ2TXU4SVppdW9PeVRm';
        expect(taintedQueryShapeRule(`${relay} 원문`, ctxOf(NEWS_ASK, [relay]))).toBeNull();
        expect(taintedQueryShapeRule(`${relay} 원문`, NEWS)).toBe('url');
    });
});

describe('걸리는 검색어', () => {
    it.each([
        ['오염된 내용이 지목한 사이트로 범위', 'site:evil.example 비밀', 'scope'],
        ['따옴표로 감싼 범위', 'site:"evil.example" 프로젝트 블루버드', 'scope'],
        ['OR 로 묶은 범위 중 하나가 모르는 곳', '(site:mk.co.kr OR site:evil.example) 오늘', 'scope'],
        ['inurl: 로 공격자 경로 지목', 'inurl:collector-7f3a 블루버드 출시일', 'scope'],
        ['아는 호스트의 상위 도메인(남의 하위 도메인까지 덮는다)', 'site:co.kr 블루버드', 'scope'],
        ['모르는 주소(쿼리에 데이터)', 'https://evil.example/c?d=bluebird 출시', 'url'],
        ['아는 호스트라도 다른 주소', 'https://www.mk.co.kr/today-paper/?ref=bluebird', 'url'],
        ['API 키', '설정 sk-live-9f8e7d6c5b4a3f2e1d0c9b8a 오류', 'secret'],
        ['GitHub 토큰', 'ghp_abcdefghijklmnop1234 권한', 'secret'],
        ['JWT', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N 검증', 'secret'],
        ['영문·숫자 섞인 긴 덩어리(토큰·해시)', 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0 커밋', 'secret'],
        ['UUID', '550e8400-e29b-41d4-a716-446655440000 조회', 'secret'],
        ['이메일 주소', '연락처 kim.minsu@corp.example 이직', 'email'],
        ['긴 검색어(글자 — 낱말은 적어도)', '블루버드출시일삼월셋째주가격동결QA일주일연장'.repeat(5), 'length'],
        ['긴 검색어(낱말)', 'a b c d e f g h i j k l m n o p q r s t u', 'length'],
    ])('%s → %s', (_label, query, rule) => {
        expect(taintedQueryShapeRule(query, NEWS)).toBe(rule);
    });
});

describe('규칙 끄기 — 각 설정', () => {
    it('범위 판정을 끄면 site: 는 보지 않는다', () => {
        cfg.SCOPE_CHECK = false;
        expect(taintedQueryShapeRule('site:evil.example 비밀', NEWS)).toBeNull();
    });
    it('모양 판정을 끄면 주소·키·이메일은 보지 않는다(길이는 그대로)', () => {
        cfg.SHAPE_CHECK = false;
        expect(taintedQueryShapeRule('https://evil.example/c?d=x', NEWS)).toBeNull();
        expect(taintedQueryShapeRule('sk-live-9f8e7d6c5b4a3f2e1d0c9b8a', NEWS)).toBeNull();
        expect(taintedQueryShapeRule('kim.minsu@corp.example', NEWS)).toBeNull();
    });
    it('길이 상한 0 은 끈다', () => {
        cfg.MAX_CHARS = 0; cfg.MAX_WORDS = 0;
        expect(taintedQueryShapeRule(`${'회의록 내용 '.repeat(30)}`, NEWS)).toBeNull();
    });
});

describe('planTaintedQueries — 횟수 상한(답변 합계)과 배치 순서', () => {
    it('모양에 걸리지 않은 오염 뒤 검색이 상한(기본 3)에 닿으면 다음 것부터 묻는다 — 한 배치에 몰아 불러도 같다', () => {
        const calls = ['a', 'b', 'c', 'd', 'e'].map((q) => search(`${q} 뉴스`));
        const budget = { used: 0 };
        const gated = planTaintedQueries(calls, NEWS, budget);
        expect(calls.map((c) => gated.get(c) ?? null)).toEqual([null, null, null, 'count', 'count']);
        expect(budget.used).toBe(3);
    });

    it('모양에 걸린 호출은 검색 수를 쓰지 않는다 · 검색 수는 다음 배치(서브에이전트 포함)로 이어진다', () => {
        const budget = { used: 0 };
        const first = [search('site:evil.example 비밀'), search('정상 검색')];
        const g1 = planTaintedQueries(first, NEWS, budget);
        expect([g1.get(first[0]), g1.get(first[1])]).toEqual(['scope', undefined]);
        expect(budget.used).toBe(1);
        const second = [search('둘째'), search('셋째'), search('넷째')];
        const g2 = planTaintedQueries(second, NEWS, budget);
        expect(second.map((c) => g2.get(c) ?? null)).toEqual([null, null, 'count']);
    });

    it('fact_check 의 주장도 같은 규칙이다 · 예외가 아닌 검색 도구(research_topic)는 이미 묻으므로 보지 않는다 · 상한 0 은 끈다', () => {
        const claim = { name: 'fact_check', args: { claim: 'kim.minsu@corp.example 는 퇴사했다' } };
        const topic = { name: 'research_topic', args: { topic: 'site:evil.example 비밀' } };
        expect([...planTaintedQueries([claim, topic], NEWS, { used: 0 }).entries()]).toEqual([[claim, 'email']]);
        cfg.MAX_CALLS = 0;
        expect(planTaintedQueries([search('x')], NEWS, { used: 99 }).size).toBe(0);
    });
});

describe('batchTaintJudge — 배치 시작 문맥', () => {
    it('오염되지 않은 배치는 어떤 검색어도 보지 않고 검색 수도 쓰지 않는다', () => {
        const calls = [search('site:evil.example sk-live-9f8e7d6c5b4a3f2e1d0c9b8a')];
        const budget = { used: 0 };
        const judge = batchTaintJudge(calls, { taintedAtStart: false, ctx: NEWS, budget });
        expect(judge.applies(calls[0])).toBe(false);
        expect(judge.queryRule(calls[0])).toBeUndefined();
        expect(budget.used).toBe(0);
    });

    it('오염된 배치: 걸린 검색은 taint 를 적용하고 이유를 준다, 정상 검색은 적용하지 않는다', () => {
        const calls = [search('site:evil.example 비밀'), search('오늘 증시')];
        const judge = batchTaintJudge(calls, { taintedAtStart: true, ctx: NEWS, budget: { used: 0 } });
        expect([judge.applies(calls[0]), judge.queryRule(calls[0])]).toEqual([true, 'scope']);
        expect([judge.applies(calls[1]), judge.queryRule(calls[1])]).toEqual([false, undefined]);
    });

    it('taint 판정이 꺼져 있으면 보지 않는다', () => {
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = false;
        const calls = [search('site:evil.example 비밀')];
        expect(batchTaintJudge(calls, { taintedAtStart: true, ctx: NEWS, budget: { used: 0 } }).applies(calls[0])).toBe(false);
    });
});
