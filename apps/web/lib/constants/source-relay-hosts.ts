/**
 * @module lib/constants/source-relay-hosts
 * @description 출처 중계 호스트 — 열리는 주소가 이 호스트면 그 주소는 원문으로 넘겨 주는 중계(리디렉션)다. 이때 출처의 `source` 가
 * 다른 도메인 꼴이면 칩 팝오버의 도메인은 `source`(언론사 도메인)다 — 2026-12-05 운영 v1.162.9 라이브: 조선일보 기사 칩이 `news.google.com`.
 * 서버 `apps/api/src/config/source-relay-hosts.ts`·iOS `ChatSourceItem.relayHosts` 와 같은 목록(짝 검사: apps/api `__tests__/web/citations.test.ts`).
 * 호스트는 소문자·앞 `www.` 없이 정확히 같아야 한다(접미사 아님).
 */
export const SOURCE_RELAY_HOSTS: readonly string[] = [
  "news.google.com", // Google News RSS 기사 주소 — 원문 기사로 리디렉션
];
