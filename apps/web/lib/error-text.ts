/**
 * @module lib/error-text
 * @description 예외 → 화면 글. 서버에 닿지 못한 요청은 브라우저 원문(`BROWSER_NETWORK_FAILURE_MESSAGES` — "Failed to fetch"·
 * "Load failed"·Firefox 의 "NetworkError …") 대신 화면 언어의 안내(`toast.networkFailure`)로 바꾼다.
 *
 * 화면은 실패 원인으로 `e instanceof Error ? e.message : …` 를 그대로 그리는 곳이 많았다 — 토스트는 ToastHost 한 곳에서
 * 바꾸고(`localizeNetworkFailure`), 화면 안 오류(인라인 문구·폼 오류·카드의 실패 원인)는 `useErrorText()` 를 거친다.
 * 판별 규칙(원문 목록·글 끝 치환)은 둘이 같은 `localizeNetworkFailureText`(`lib/network-failure-text` — React 의존 없음) 하나다.
 *
 * 서버가 준 오류 문구(HTTP 상태를 단 예외)와 요청 중단(AbortError)의 원문은 그대로다.
 */
import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { ApiError } from "@/lib/api-client";
import { localizeNetworkFailureText } from "@/lib/network-failure-text";

/** 서버가 응답한 오류인지 — `ApiError` 또는 HTTP 상태(`status`)를 옮겨 단 래퍼(화면·add-on 이 ApiError 를 감싼 것). 그 문구는 서버의 말이다 */
function isServerResponse(e: Error): boolean {
  return e instanceof ApiError || typeof (e as { status?: unknown }).status === "number";
}

/**
 * `e instanceof Error ? e.message : fallback` 과 같되, 서버에 닿지 못한 요청의 브라우저 원문만 `networkFailure` 로 바꾼다.
 * 메시지가 빈 Error 는 종전처럼 빈 글을 돌려준다(호출부의 `||` 폴백이 그대로 돈다).
 */
export function errorText(e: unknown, fallback: string, networkFailure: string): string {
  if (!(e instanceof Error)) return fallback;
  if (isServerResponse(e)) return e.message;
  return localizeNetworkFailureText(e.message, networkFailure);
}

/** 서버가 준 오류 코드(`{ error: { code } }`) — 문구를 화면 언어로 고를 때 쓴다. 서버의 오류가 아니거나 코드가 없으면 undefined */
export function apiErrorCode(e: unknown): string | undefined {
  const code = e instanceof ApiError ? (e.body as { error?: { code?: unknown } } | null | undefined)?.error?.code : undefined;
  return typeof code === "string" ? code : undefined;
}

/** `useErrorText()` 가 돌려주는 함수 — `(e, fallback)` */
export type ErrorTextFn = (e: unknown, fallback: string) => string;

/**
 * 화면 안 오류에 쓸 `errorText` — 화면 언어의 안내를 묶어 둔다. 토스트(`notify`)는 ToastHost 가 바꾸므로 쓰지 않아도 된다.
 * 문구는 토스트와 같은 `toast.networkFailure` 를 함께 쓴다(같은 상황·같은 안내).
 */
export function useErrorText(): ErrorTextFn {
  const networkFailure = useTranslations("toast")("networkFailure");
  return useCallback((e: unknown, fallback: string) => errorText(e, fallback, networkFailure), [networkFailure]);
}
