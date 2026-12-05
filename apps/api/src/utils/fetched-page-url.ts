/**
 * 읽은 페이지의 출처 주소 — 가져오기가 리디렉션을 따라갔으면 그 끝 주소.
 *
 * `safeFetch`(security/ssrf-guard)는 hop 마다 SSRF 검사를 하며 3xx 를 직접 따라가고 마지막 hop 의 응답을 돌려준다 —
 * 표준 `Response.url` 은 그 hop 의 주소(조각 `#…` 제외)라 곧 끝 주소다. 이 함수는 그 값을 읽기만 한다.
 *
 * 배경(2026-12-05 운영 v1.162.4): 모델이 글 번호 없는 Discourse 주소 `…/t/<slug>/` 를 `extract_webpage` 로 읽었고
 * 서버는 `…/t/<slug>/17664` 로 301 이동해 본문을 받았는데, 출처에는 요청 주소가 남아 사용자 눈에 잘린 가짜 주소로 보였다.
 *
 * @module utils/fetched-page-url
 */

/**
 * 출처로 쓸 주소. 이동이 없었으면(요청 주소의 조각을 뗀 정규형과 같으면) 요청 주소를 **그대로** 돌려준다 — 종전 표기 유지
 * (`https://a.com` → `https://a.com/` 같은 정규화만으로 주소가 바뀌지 않게). 끝 주소를 알 수 없으면(빈 값·대역 응답·파싱 불가·
 * http(s) 가 아님) 역시 요청 주소.
 */
export function finalPageUrl(requestedUrl: string, responseUrl: string | undefined): string {
    if (!responseUrl) return requestedUrl;
    let requested: URL;
    let final: URL;
    try {
        requested = new URL(requestedUrl);
        final = new URL(responseUrl);
    } catch {
        return requestedUrl;
    }
    if (final.protocol !== 'http:' && final.protocol !== 'https:') return requestedUrl;
    requested.hash = '';
    return requested.href === final.href ? requestedUrl : final.href;
}
