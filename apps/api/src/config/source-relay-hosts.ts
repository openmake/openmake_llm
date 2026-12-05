/**
 * 출처 중계 호스트 — 열리는 주소가 이 호스트면 그 주소는 출처가 아니라 원문으로 넘겨 주는 중계(리디렉션)다.
 * provider 가 원 출처 도메인을 함께 알려 준 결과(Google News RSS 항목의 `<source url="…">`)는 표시 도메인을 그 도메인으로 한다 —
 * 2026-12-05 운영 v1.162.9 라이브: 조선일보 기사 칩의 팝오버 도메인이 `news.google.com` 이었다(열리는 주소는 구글 리디렉션 그대로 둔다).
 *
 * 호스트는 소문자·앞 `www.` 없이 **정확히 같아야** 한다(접미사 아님). 서버 `relayOriginDomain`(tools/web-search/format-sources)·
 * 웹 `apps/web/lib/constants/source-relay-hosts.ts`·iOS `ChatSourceItem.relayHosts` 가 같은 목록을 쓴다
 * (짝 검사: `__tests__/web/citations.test.ts`).
 *
 * @module config/source-relay-hosts
 */
export const SOURCE_RELAY_HOSTS: readonly string[] = [
    'news.google.com', // Google News RSS 기사 주소(`/rss/articles/…`) — 원문 기사로 리디렉션
];
