/**
 * @module lib/error-text
 * @description 예외 → 화면 글. 서버에 닿지 못한 요청은 브라우저 원문(`BROWSER_NETWORK_FAILURE_MESSAGES` — "Failed to fetch"·
 * "Load failed"·Firefox 의 "NetworkError …") 대신 화면 언어의 안내(`toast.networkFailure`)로 바꾼다.
 *
 * 화면은 실패 원인으로 `e instanceof Error ? e.message : …` 를 그대로 그리는 곳이 많았다 — 토스트는 ToastHost 한 곳에서
 * 바꾸고(`localizeNetworkFailure`), 화면 안 오류(인라인 문구·폼 오류·카드의 실패 원인)는 `useErrorText()` 를 거친다.
 * 판별 규칙(원문 목록·글 끝 치환)은 둘이 같은 `localizeNetworkFailureText`(`lib/network-failure-text` — React 의존 없음) 하나다.
 *
 * 서버가 준 오류(HTTP 상태를 단 예외)는 코드를 알면 화면 언어로 옮긴다(`lib/server-error-text`). 모르는 코드의 글과 요청 중단(AbortError)의 원문은 그대로다.
 */
import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { ApiError } from "@/lib/api-client";
import { localizeNetworkFailureText } from "@/lib/network-failure-text";
import { useServerText } from "@/lib/server-error-text";

/** 서버가 응답한 오류인지 — `ApiError` 또는 HTTP 상태(`status`)를 옮겨 단 래퍼(화면·add-on 이 ApiError 를 감싼 것). 그 문구는 서버의 말이다 */
function isServerResponse(e: Error): boolean {
  return e instanceof ApiError || typeof (e as { status?: unknown }).status === "number";
}

/** 서버에 닿지 못한 요청인지 — 브라우저의 원문으로 안다 */
const isNetworkFailure = (e: Error): boolean => localizeNetworkFailureText(e.message, "") !== e.message;

/**
 * `e instanceof Error ? e.message : fallback` 과 같되, 서버에 닿지 못한 요청의 브라우저 원문만 `networkFailure` 로 바꾼다.
 * `serverText` 를 주면 서버가 응답한 오류의 글을 그것으로 만든다.
 * 메시지가 빈 Error 는 종전처럼 빈 글을 돌려준다(호출부의 `||` 폴백이 그대로 돈다).
 */
export function errorText(e: unknown, fallback: string, networkFailure: string, serverText: (e: Error) => string = (x) => x.message): string {
  if (!(e instanceof Error)) return fallback;
  if (isServerResponse(e)) return serverText(e);
  return localizeNetworkFailureText(e.message, networkFailure);
}

/** `useErrorText()` 가 돌려주는 함수 — `(e, fallback)` */
export type ErrorTextFn = (e: unknown, fallback: string) => string;

/**
 * 화면의 오류 글에 쓸 `errorText` — 화면 언어의 안내를 묶어 둔다. 토스트에 원인을 끼울 때도 이것을 쓴다(ToastHost 는 브라우저의 네트워크 실패만 바꾼다).
 * 문구는 토스트와 같은 `toast.networkFailure` 를 함께 쓴다(같은 상황·같은 안내).
 */
export function useErrorText(): ErrorTextFn {
  const networkFailure = useTranslations("toast")("networkFailure");
  const serverText = useServerText().ofError;
  return useCallback((e: unknown, fallback: string) => errorText(e, fallback, networkFailure, serverText), [networkFailure, serverText]);
}

/**
 * 요청 하나를 보내는 양식의 오류 글 — 서버가 거절했거나 닿지 못한 것만 까닭을 말하고, 그 밖의 오류(코드의 `TypeError` 등)는 화면의 글(`fallback`)을 보인다.
 * 화면이 제 글로 오류를 던지는 자리에서는 쓰지 않는다 — 그 글이 사라진다.
 */
export function useRequestErrorText(): ErrorTextFn {
  const errorText = useErrorText();
  return useCallback((e: unknown, fallback: string) => (e instanceof Error && (isServerResponse(e) || isNetworkFailure(e)) ? errorText(e, fallback) : fallback), [errorText]);
}
