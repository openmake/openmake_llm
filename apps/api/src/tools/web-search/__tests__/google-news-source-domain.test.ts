/**
 * Google News 출처의 표시 도메인 — 2026-12-05 운영 v1.162.9 라이브: 칩 65 팝오버의 제목은 `… - 조선일보` 인데 도메인이
 * `news.google.com` 이었다("원문 열기"는 `https://news.google.com/rss/articles/CBMi…?oc=5` 리디렉션 — 링크는 그대로 둔다).
 * RSS 항목의 `<source url="https://www.chosun.com">`(provider 가 `SearchResult.siteUrl` 로 싣는다 — #2293)의 호스트를 출처의 `source` 에
 * 언론사 도메인으로 싣는다(중계 호스트일 때만).
 */
jest.mock('../search-orchestrator', () => ({ performWebSearch: jest.fn() }));

import { searchGoogleNews } from '../providers';
import { relayOriginDomain, toSourceRefs } from '../format-sources';
import { performWebSearch } from '../search-orchestrator';
import { webSearchExecutor } from '../../../services/orchestrator/executors/web';
import type { SearchResult } from '../types';

const LIVE_URL = 'https://news.google.com/rss/articles/CBMihwFBVV95cUxOZDk3VzIyVktJSjFQemVDUjRIaEpZRE5VQ3d1b2loZ2c2bEJqMWY4UGZWck9lRWd3RTloWHAxWG9RV2VLY1dVbHhsN2hDbmsyellaMjlUREd4Y2x6SGNOUFVMaHJfZHdKWFJ1YVMzNkFOV1BXbmMwZWhVNEYyZ2dJQWJ4S1U5Zmc?oc=5';
const LIVE_TITLE = '尹 ‘평양 무인기 침투’ 2심 30년→23년 감형… 외환 혐의 일부 무죄로 - 조선일보';

/** Google News RSS 응답 모양 — 라이브 항목 + 변형(CDATA·XML 엔티티·url 속성 없음) */
const RSS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rss version="2.0"><channel><title>뉴스</title>
<item><title>${LIVE_TITLE}</title><link>${LIVE_URL}</link><guid isPermaLink="false">CBMi1</guid><pubDate>Fri, 05 Dec 2026 01:00:00 GMT</pubDate><description>요약</description><source url="https://www.chosun.com">조선일보</source></item>
<item><title><![CDATA[철도노조 총파업 예고 - 한겨레]]></title><link>https://news.google.com/rss/articles/CBMi2?oc=5</link><source url="https://www.hani.co.kr/arti?x=1&amp;y=2"><![CDATA[한겨레]]></source></item>
<item><title>이름에 점이 있는 언론사 - Chosun.com</title><link>https://news.google.com/rss/articles/CBMi3?oc=5</link><source>Chosun.com</source></item>
</channel></rss>`;

describe('Google News RSS → 출처의 표시 도메인', () => {
    let fetchSpy: jest.SpyInstance;
    beforeEach(() => {
        fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(RSS, { status: 200 }));
    });
    afterEach(() => fetchSpy.mockRestore());

    it('라이브 항목 — 결과의 원 게시처 주소(siteUrl)에서 출처 source 는 chosun.com, 열리는 주소는 구글 리디렉션 그대로', async () => {
        const results = await searchGoogleNews('윤석열 무인기', 'ko');
        expect(results[0]).toEqual(expect.objectContaining({ title: LIVE_TITLE, url: LIVE_URL, source: '조선일보', snippet: '출처: 조선일보', siteUrl: 'https://www.chosun.com' }));
        const [ref] = toSourceRefs(results);
        expect(ref).toEqual(expect.objectContaining({ n: 1, url: LIVE_URL, title: LIVE_TITLE, source: 'chosun.com' }));
    });

    it('CDATA 이름·XML 엔티티가 든 url 속성도 호스트를 뽑는다, url 속성이 없으면 종전대로 news.google.com', async () => {
        const refs = toSourceRefs(await searchGoogleNews('철도노조', 'ko'));
        expect(refs.map((r) => r.source)).toEqual(['chosun.com', 'hani.co.kr', 'news.google.com']);
    });

    it('오케스트레이터 검색 작업도 원 출처 도메인을 넘겨 종합 블록 출처가 같은 도메인이다', async () => {
        (performWebSearch as jest.Mock).mockResolvedValue(await searchGoogleNews('윤석열 무인기', 'ko'));
        const out = await webSearchExecutor({ instruction: '윤석열 무인기 항소심' } as never, { lang: 'ko', userMessage: '', userId: 'u1' } as never);
        expect(toSourceRefs(out.sources ?? [])[0].source).toBe('chosun.com');
    });
});

describe('relayOriginDomain — #2287 "주소 호스트가 먼저" 규칙의 결정적 예외', () => {
    it('중계 호스트 + 다른 도메인 꼴이면 그 도메인(앞 www. 제거)', () => {
        expect(relayOriginDomain('news.google.com', 'chosun.com')).toBe('chosun.com');
        expect(relayOriginDomain('news.google.com', 'www.hani.co.kr')).toBe('hani.co.kr');
    });

    it('옛 데이터 모양(언론사 이름 글자·대문자 섞인 이름)·같은 호스트·빈 값은 예외가 아니다', () => {
        for (const c of ['조선일보', 'Chosun.com', 'news.google.com', 'MK.co.kr', 'chosun', 'chosun.com/', 'http://chosun.com', '', undefined]) {
            expect(relayOriginDomain('news.google.com', c)).toBeUndefined();
        }
    });

    it('중계 호스트가 아닌 주소는 언제나 주소 호스트 — 일반 결과는 #2287 규칙 그대로', () => {
        expect(relayOriginDomain('huffingtonpost.kr', 'naver.com')).toBeUndefined();
        const results: SearchResult[] = [
            { title: '원문 기사', url: 'https://www.huffingtonpost.kr/article/261995', snippet: '', source: 'naver.com' },
            { title: '잘못 실린 원 출처', url: 'https://example.com/a', snippet: '', source: 'example.com', siteUrl: 'https://other.example' },
            { title: '구글 결과(이름 없는 중계 아님)', url: 'https://www.google.com/search?q=x', snippet: '', source: 'google.com', siteUrl: 'https://www.chosun.com' },
        ];
        expect(toSourceRefs(results).map((r) => r.source)).toEqual(['huffingtonpost.kr', 'example.com', 'google.com']);
    });
});
