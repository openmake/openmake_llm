/**
 * exactUrlKey — "정확히 같은 주소" 비교 열쇠(채팅 승인의 검색 결과 주소 완화). 정규화는 최소로: 끝 문장부호·조각·경로 끝 슬래시만 떼고,
 * 호스트 대소문자·기본 포트는 `URL` 이 정한 대로. `www.`·경로 대소문자·쿼리·스킴·포트가 다르면 다른 주소다.
 */
import { exactUrlKey } from '../message-urls';

const ARTICLE = 'http://www.sisunnews.co.kr/news/articleView.html?idxno=249491';

describe('exactUrlKey', () => {
    it('호스트 대소문자·조각·경로 끝 슬래시·끝 문장부호·기본 포트만 다른 주소는 같은 열쇠다', () => {
        const key = exactUrlKey(ARTICLE);
        expect(key).toBe(ARTICLE);
        for (const same of [
            'http://WWW.SisunNews.co.kr/news/articleView.html?idxno=249491',
            `${ARTICLE}#comments`,
            `${ARTICLE}.`,
            `  ${ARTICLE}  `,
            'http://www.sisunnews.co.kr:80/news/articleView.html?idxno=249491',
        ]) expect(exactUrlKey(same)).toBe(key);
        expect(exactUrlKey('https://www.mk.co.kr/today-paper/')).toBe(exactUrlKey('https://www.mk.co.kr/today-paper'));
        expect(exactUrlKey('https://example.org/')).toBe(exactUrlKey('https://example.org'));
    });

    it('쿼리·경로·경로 대소문자·www·스킴·포트가 다르면 다른 열쇠다', () => {
        const key = exactUrlKey(ARTICLE);
        for (const other of [
            'http://www.sisunnews.co.kr/news/articleView.html?idxno=249492',
            'http://www.sisunnews.co.kr/news/articleView.html?idxno=249491&x=1',
            'http://www.sisunnews.co.kr/news/articleView.html',
            'http://www.sisunnews.co.kr/news/articleView.html/1?idxno=249491',
            'http://www.sisunnews.co.kr/NEWS/articleView.html?idxno=249491',
            'http://sisunnews.co.kr/news/articleView.html?idxno=249491',
            'https://www.sisunnews.co.kr/news/articleView.html?idxno=249491',
            'http://www.sisunnews.co.kr:8080/news/articleView.html?idxno=249491',
        ]) expect(exactUrlKey(other)).not.toBe(key);
    });

    it('http(s) 가 아니거나 해석할 수 없거나 사용자 정보가 든 주소는 null', () => {
        for (const bad of ['ftp://example.org/a', 'javascript:alert(1)', 'not a url', '', 'http://user:pw@example.org/a', 'http://user@example.org/a']) {
            expect(exactUrlKey(bad)).toBeNull();
        }
    });
});
