/**
 * 네이버 뉴스 결과 → 구조화 출처의 표시 도메인 — 2026-12-05 운영 v1.162.8 라이브(한 건):
 * 인용 칩 팝오버의 "열기"는 원문(huffingtonpost.kr)인데 도메인 표기만 `naver.com` 이었다.
 * provider 가 결과마다 `source: 'naver.com'`(공급원 라벨)을 싣고, 출처 조립(`toSourceRefs`)이 그 라벨을 도메인으로 썼다.
 * 출처의 도메인은 **실제 열리는 주소**(`url`)에서 뽑아야 한다.
 */
import { searchNaverNews } from '../regional-providers';
import { buildNaverSearchRequest } from '../naver-client';
import { toSourceRefs } from '../../../tools/web-search/format-sources';

jest.mock('../naver-client', () => ({ buildNaverSearchRequest: jest.fn() }));

const mockBuild = buildNaverSearchRequest as jest.Mock;
const mockFetch = jest.fn();

const TITLE = '철도노조 “12월10일부터 무기한 총파업”, 서울 지하철도 25일부터 파업 예고';
const ORIGINAL = 'https://www.huffingtonpost.kr/article/261995';

function respondWith(items: Array<Record<string, string>>) {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ items }) });
}

beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = mockFetch as unknown as typeof fetch;
    mockBuild.mockResolvedValue({ url: 'https://openapi.example/v1/search/news.json?query=q', headers: {}, route: 'legacy' });
});

describe('네이버 뉴스 → 출처 도메인', () => {
    it('라이브 모양 — 원문 기사 주소(link = originallink)면 도메인도 원문(huffingtonpost.kr)', async () => {
        respondWith([{ title: `<b>철도노조</b>${TITLE.slice(4)}`, link: ORIGINAL, originallink: ORIGINAL, description: '요약', pubDate: 'Fri, 05 Dec 2026 09:00:00 +0900' }]);

        const results = await searchNaverNews('오늘 한국 주요 뉴스', 5);
        expect(results[0].source).toBe('naver.com'); // provider 라벨은 그대로(검색 결과 표기·프롬프트용)

        const [ref] = toSourceRefs(results, { numberOffset: 85 });
        expect(ref.n).toBe(86);
        expect(ref.title).toBe(TITLE);
        expect(ref.url).toBe(ORIGINAL);
        expect(ref.source).toBe('huffingtonpost.kr');
    });

    it('네이버 뉴스 링크가 따로 오면 주소는 그 링크이고 도메인도 그 링크의 것(링크와 어긋나지 않는다)', async () => {
        respondWith([{ title: TITLE, link: 'https://n.news.naver.com/mnews/article/001/0000000001', originallink: ORIGINAL, description: '요약' }]);

        const [ref] = toSourceRefs(await searchNaverNews('q', 5));
        expect(ref.url).toBe('https://n.news.naver.com/mnews/article/001/0000000001');
        expect(ref.source).toBe('n.news.naver.com');
    });

    it('link 가 비면 originallink 로 열리고 도메인도 원문', async () => {
        respondWith([{ title: TITLE, link: '', originallink: ORIGINAL, description: '' }]);

        const [ref] = toSourceRefs(await searchNaverNews('q', 5));
        expect(ref.url).toBe(ORIGINAL);
        expect(ref.source).toBe('huffingtonpost.kr');
    });
});
