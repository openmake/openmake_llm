/**
 * 사전 웹 검색 — 사용자가 준 주소(URL)는 검색어 낱말이 아니다.
 *
 * 배경(2026-12-05 운영 v1.162.4, 로컬 모델): "https://forum.cosmos.network 과 https://x.com/cosmoshub 를 조사해서 …
 * 최근 1개월 …" 이 "최근" 으로 시사 질의가 되어 사전 검색이 돌았고, 지시문만 걷힌 채 주소째 검색어가 됐다(운영 로그
 * `[WebSearch] 쿼리: https://forum.cosmos.network 과 https://x.com/cosmoshub 를 …`). 네이버 25건이 전부 무관(주식 글·
 * 나무위키 논란 문서 등)했고 그중 18건이 출처 1~18 로 저장돼 사용자에게 "출처 주소가 모두 가짜 같다" 로 보였다.
 *
 * 검색 호출만 대역이고 검색어 조립(cleanSearchQuery·buildWebSearchContext)은 실제 코드다.
 */
jest.mock('../search-orchestrator', () => ({
    performWebSearch: jest.fn(async () => [
        { title: '무관한 글', url: 'https://unrelated.example/1', snippet: '주식 이야기' },
    ]),
}));

import { buildWebSearchContext } from '../build-search-context';
import { cleanSearchQuery } from '../query-cleaner';
import { performWebSearch } from '../search-orchestrator';
import { MESSAGE_URL_PATTERN } from '../../../config/message-urls';

const mockSearch = performWebSearch as jest.MockedFunction<typeof performWebSearch>;

/** 사용자 질문 원문 */
const REPORTED = 'https://forum.cosmos.network 과 https://x.com/cosmoshub 를 조사해서 실제 가격변동 영향이 있는 최근 1개월 동안 가장 많이 이야기 되는 주제를 찾아서 요약 정리해서 보고해.';
/** 운영 로그에 찍힌 검색어 */
const LOGGED_QUERY = 'https://forum.cosmos.network 과 https://x.com/cosmoshub 를 실제 가격변동 영향이 있는 최근 1개월 동안 가장 많이 이야기 되는 주제를 요약';

const build = (message: string, extra: { webSearchEnabled?: boolean; explicitlyDisabled?: boolean } = {}) =>
    buildWebSearchContext({ message, userLang: 'ko', webSearchEnabled: extra.webSearchEnabled ?? false, explicitlyDisabled: extra.explicitlyDisabled });

beforeEach(() => mockSearch.mockClear());

describe('재현 — 종전 검색어 조립', () => {
    it('지시문만 걷어 운영 로그의 검색어를 그대로 만든다(주소가 낱말로 들어간다)', () => {
        expect(cleanSearchQuery(REPORTED)).toBe(LOGGED_QUERY);
    });
});

describe('시사 낱말로 저절로 켜진 사전 검색 — 주소를 준 턴', () => {
    it('검색하지 않고 출처도 안전망 경고도 없다(읽을 곳은 사용자가 준 주소)', async () => {
        const r = await build(REPORTED);
        expect(r.isCurrentEventsQuery).toBe(true); // "최근"
        expect(mockSearch).not.toHaveBeenCalled();
        expect(r.webSearchContext).toBe('');
        expect(r.sources).toEqual([]);
    });

    it('주소 속 낱말(news)로 시사 판정이 나도 같다', async () => {
        const r = await build('https://example.com/news/123 요약해줘');
        expect(r.isCurrentEventsQuery).toBe(true);
        expect(mockSearch).not.toHaveBeenCalled();
        expect(r.webSearchContext).toBe('');
    });
});

describe('주소가 없는 메시지 — 종전과 한 글자도 다르지 않다', () => {
    it('검색어는 cleanSearchQuery(원문) 그대로', async () => {
        const msg = '최근 1개월 코스모스 허브 거버넌스에서 가장 많이 이야기 되는 주제를 조사해서 보고해';
        await build(msg);
        expect(mockSearch).toHaveBeenCalledTimes(1);
        expect(mockSearch.mock.calls[0][0]).toBe(cleanSearchQuery(msg));
        expect(mockSearch.mock.calls[0][0]).toBe('최근 1개월 코스모스 허브 거버넌스에서 가장 많이 이야기 되는 주제를');
    });

    it('사용자가 켠 검색도 검색어가 같다', async () => {
        const msg = '지금 대한민국 대통령이 누구인지 웹 검색 결과를 바탕으로 한 문장으로 알려줘.';
        await build(msg, { webSearchEnabled: true });
        expect(mockSearch.mock.calls[0][0]).toBe(cleanSearchQuery(msg));
    });

    it('시사 질의가 0건이면 안전망 경고는 종전대로 붙는다', async () => {
        mockSearch.mockResolvedValueOnce([]);
        const r = await build('오늘 뉴스 알려줘');
        expect(mockSearch).toHaveBeenCalledTimes(1);
        expect(r.webSearchContext).toContain('## ⚠️');
    });
});

describe('사용자가 켠 웹 검색(webSearchEnabled) — 주소를 준 턴', () => {
    it('검색은 돌되 주소는 검색어에 없다', async () => {
        await build(REPORTED, { webSearchEnabled: true });
        expect(mockSearch).toHaveBeenCalledTimes(1);
        const query = mockSearch.mock.calls[0][0];
        expect(query).toBe('과 를 실제 가격변동 영향이 있는 최근 1개월 동안 가장 많이 이야기 되는 주제를 요약');
        expect(query).not.toMatch(/https?:|forum\.cosmos|x\.com|cosmoshub/);
    });

    it('주소를 빼면 남는 말이 없는 메시지는 검색하지 않고 안전망 경고도 붙이지 않는다', async () => {
        const r = await build('https://example.com/news/1 과 https://example.org', { webSearchEnabled: true });
        expect(r.isCurrentEventsQuery).toBe(true);
        expect(mockSearch).not.toHaveBeenCalled();
        expect(r.webSearchContext).toBe('');
    });
});

describe('종전대로 두는 것', () => {
    it('사용자가 끈 검색(explicitlyDisabled)은 주소가 있어도 시사 질의면 안전망 경고를 붙인다', async () => {
        const r = await build(REPORTED, { explicitlyDisabled: true });
        expect(mockSearch).not.toHaveBeenCalled();
        expect(r.webSearchContext).toContain('## ⚠️');
    });

    it('시사 질의도 아니고 검색도 안 켰으면 주소가 있어도 아무것도 하지 않는다', async () => {
        const r = await build('https://example.com 이 페이지 요약해줘');
        expect(r.isCurrentEventsQuery).toBe(false);
        expect(mockSearch).not.toHaveBeenCalled();
        expect(r.webSearchContext).toBe('');
    });
});

describe('주소 판정(config/message-urls) — URL 사전 분석과 같은 패턴', () => {
    it('질문 속 주소 2개를 찾는다', () => {
        expect(REPORTED.match(MESSAGE_URL_PATTERN)).toEqual(['https://forum.cosmos.network', 'https://x.com/cosmoshub']);
    });

    it('긴 글에서 되추적하지 않는다(주소 조각이 수만 번 나와도 선형)', async () => {
        const long = `${'http:/ https:/ http:x https: '.repeat(20_000)}${'h'.repeat(200_000)} 최근 소식`;
        const started = Date.now();
        expect(long.match(MESSAGE_URL_PATTERN)).toBeNull();
        await build(`https://example.com ${long}`, { webSearchEnabled: true });
        expect(Date.now() - started).toBeLessThan(2000);
        expect(mockSearch).toHaveBeenCalledTimes(1);
        expect(mockSearch.mock.calls[0][0]).not.toContain('https://example.com');
    });
});
