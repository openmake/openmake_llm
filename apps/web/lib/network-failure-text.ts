/**
 * @module lib/network-failure-text
 * @description 서버에 닿지 못한 요청의 브라우저 원문(`BROWSER_NETWORK_FAILURE_MESSAGES`)을 화면 언어의 안내로 바꾸는 판별 규칙.
 *
 * 토스트(`lib/toast.ts` `localizeNetworkFailure`)와 화면 안 오류(`lib/error-text.ts` `errorText`·`useErrorText`)가 같은
 * 규칙 하나를 쓴다. 토스트 모듈은 훅이 아니라 컴포넌트 밖에서도 부르는 함수 모듈이라, 이 파일은 React·next-intl·
 * api-client 에 기대지 않는다 — 원문 목록 상수만 가져온다.
 */
import { BROWSER_NETWORK_FAILURE_MESSAGES } from "@/lib/constants/network-failure";

/** 원문 바로 앞 글자가 낱말의 일부인지 — 원문이 서버 문장의 한 조각일 때는 바꾸지 않는다 */
const WORD_CHAR_AT_END = /[\p{L}\p{N}]$/u;

/**
 * 글 끝의 브라우저 네트워크 실패 원문(`BROWSER_NETWORK_FAILURE_MESSAGES`)을 `localized` 로 바꾼다.
 * 원문이 글 전체이거나(`detail: e.message`) 구분 기호 뒤의 끝일 때만(`t("…", { error: e.message })` —
 * 5개 언어 문구가 모두 "…: {error}" 처럼 끝에 원인을 둔다) 바꾸고, 그 밖의 글은 그대로 둔다.
 */
export function localizeNetworkFailureText(text: string, localized: string): string {
  for (const raw of BROWSER_NETWORK_FAILURE_MESSAGES) {
    if (!text.endsWith(raw)) continue;
    const head = text.slice(0, text.length - raw.length);
    if (!WORD_CHAR_AT_END.test(head)) return head + localized;
  }
  return text;
}
