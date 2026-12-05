import type { WsServerEvent } from "@openmake/shared-types";

type WsErrorEvent = Extract<WsServerEvent, { type: "error" }>;

/**
 * 서버 안내문이 이미 다시 시도할 수 있는 시점을 담고 있는 오류 분류 — retryAfter 를 다시 덧붙이지 않는다.
 * (사용량 한도 초과는 서버가 사용자 언어로 "약 1시간 후 다시 시도할 수 있습니다" 를 붙여 보낸다.)
 */
const RETRY_IN_SERVER_MESSAGE = new Set(["quota_exceeded"]);

/**
 * 안내문에 "약 N초 후 다시 시도할 수 있습니다" 를 붙인 화면 언어 문구 — 호출부가 next-intl
 * `chatSocket.withRetryAfter`(`{message}`·`{seconds}`)로 만든다.
 */
export type WithRetryAfter = (message: string, seconds: number) => string;

/** WS error 이벤트의 표시 문구 — 채팅과 비교 레인이 함께 쓴다 */
export function wsErrorText(
  data: Pick<WsErrorEvent, "message" | "errorType" | "retryAfter">,
  fallback: string,
  withRetryAfter: WithRetryAfter,
): string {
  const text = data.message ?? fallback;
  if (typeof data.retryAfter === "number" && data.retryAfter > 0 && !RETRY_IN_SERVER_MESSAGE.has(data.errorType ?? "")) {
    return withRetryAfter(text, Math.ceil(data.retryAfter));
  }
  return text;
}
