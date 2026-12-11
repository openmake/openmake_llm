/**
 * @module lib/constants/network-failure
 * @description 브라우저 fetch 가 응답 없이 끝났을 때(TypeError) 싣는 원문 (No-Hardcoding L2).
 *
 * 화면은 실패 원인으로 `e.message` 를 그대로 보여 주는 곳이 많아, 서버에 닿지 못한 요청은
 * "공유 변경 실패: Failed to fetch" 처럼 브라우저 원문이 사용자에게 나갔다(v1.171.0 운영).
 * 토스트(`lib/toast.ts` `localizeNetworkFailure`)와 화면 안 오류(`lib/error-text.ts` `useErrorText`)가 이 원문을
 * 화면 언어의 안내(`toast.networkFailure`)로 바꾼다 — 판별 규칙은 `lib/network-failure-text.ts` `localizeNetworkFailureText` 하나.
 *
 * 요청 중단(AbortError — "The user aborted a request." 등)의 원문은 넣지 않는다: 중단은 네트워크 실패가 아니다.
 */
export const BROWSER_NETWORK_FAILURE_MESSAGES: readonly string[] = [
  "Failed to fetch", // Chromium(Chrome·Edge)
  "Load failed", // Safari(WebKit)
  "NetworkError when attempting to fetch resource.", // Firefox
];
