/**
 * REST 호출이 실패한 까닭 — 알림·콘솔에 "왜" 를 남기려고 나눈다.
 * 대화 삭제 실패가 원인 없는 한 줄("대화 삭제에 실패했습니다")뿐이라 403·500·연결 끊김을 구분할 수 없었다(2026-12-05).
 *  - http: 서버가 응답했다 — 상태와 오류 코드(`error.code`)
 *  - network: 응답을 받지 못했다 — fetch 가 거절됐다(연결 끊김·요청 중단). 요청이 서버에 닿아 이미 처리됐을 수 있다.
 *  - unknown: 그 밖의 예외
 * 요청 한 건의 예외만 넘길 것 — 화면 갱신 같은 다른 코드의 예외까지 받으면 network 로 잘못 읽힌다.
 */
import { ApiError } from "@/lib/api-client";

export type RequestFailure =
  | { kind: "http"; status: number; code?: string; message: string }
  | { kind: "network"; name: string; message: string }
  | { kind: "unknown"; name: string; message: string };

export function describeRequestFailure(err: unknown): RequestFailure {
  if (err instanceof ApiError) {
    const code = (err.body as { error?: { code?: unknown } } | null | undefined)?.error?.code;
    return { kind: "http", status: err.status, ...(typeof code === "string" && code ? { code } : {}), message: err.message };
  }
  // fetch 는 응답 없이 끝나면 TypeError(연결 실패·페이지의 요청 중단) 또는 AbortError(호출자 취소)로 거절한다
  if (err instanceof Error && (err.name === "TypeError" || err.name === "AbortError")) {
    return { kind: "network", name: err.name, message: err.message };
  }
  if (err instanceof Error) return { kind: "unknown", name: err.name, message: err.message };
  return { kind: "unknown", name: typeof err, message: String(err) };
}

/** next-intl `requestFailure` 네임스페이스 번역 함수(호출부의 `useTranslations("requestFailure")`) */
export type RequestFailureTranslator = (
  key: "http" | "httpWithCode" | "network" | "unknown",
  values?: Record<string, string | number>,
) => string;

/** 알림에 붙일 한 줄 — 화면 언어 */
export function requestFailureText(f: RequestFailure, t: RequestFailureTranslator): string {
  if (f.kind === "http") return f.code ? t("httpWithCode", { status: f.status, code: f.code }) : t("http", { status: f.status });
  if (f.kind === "network") return t("network");
  return t("unknown", { name: f.name });
}
