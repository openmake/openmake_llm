/**
 * finalPageUrl — 읽은 페이지의 출처 주소(리디렉션을 따라간 끝 주소, 이동이 없으면 요청 주소 그대로).
 */
import { finalPageUrl } from '../fetched-page-url';

const SLUG = 'https://forum.cosmos.network/t/proposal-draft-update-the-blocks-per-year-parameter-tokenomics-workstream-1-of-4/';

describe('finalPageUrl', () => {
    it('다른 주소로 이동했으면 끝 주소', () => {
        expect(finalPageUrl(SLUG, `${SLUG}17664`)).toBe(`${SLUG}17664`);
    });

    it('이동이 없으면 요청 주소를 그대로 — 정규화(끝 슬래시·호스트 대소문자)만으로 바꾸지 않는다', () => {
        expect(finalPageUrl('https://a.com', 'https://a.com/')).toBe('https://a.com');
        expect(finalPageUrl('https://A.com/Path', 'https://a.com/Path')).toBe('https://A.com/Path');
    });

    it('조각(#…)만 다르면 이동이 아니다 — 요청 주소의 조각을 남긴다', () => {
        expect(finalPageUrl('https://a.com/doc#sec-2', 'https://a.com/doc')).toBe('https://a.com/doc#sec-2');
    });

    it('끝 주소를 알 수 없으면(빈 값·undefined·파싱 불가·http(s) 아님) 요청 주소', () => {
        expect(finalPageUrl(SLUG, '')).toBe(SLUG);
        expect(finalPageUrl(SLUG, undefined)).toBe(SLUG);
        expect(finalPageUrl(SLUG, 'not a url')).toBe(SLUG);
        expect(finalPageUrl('not a url', 'https://a.com/')).toBe('not a url');
        expect(finalPageUrl(SLUG, 'javascript:alert(1)')).toBe(SLUG);
    });
});
