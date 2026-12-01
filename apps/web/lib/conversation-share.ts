/**
 * 대화 공유(198) — 웹 공통 헬퍼. 판정은 서버가 한다; 여기는 오류 코드 → 안내 키, 로그인 이동만.
 */
import { CONVERSATION_SHARE_ERROR_CODES } from "@openmake/shared-types";
import { ApiError } from "@/lib/api-client";
import { loginHref } from "@/lib/login-return";

export function sharedConversationPath(shareId: string): string {
  return `/shared/conversation/${encodeURIComponent(shareId)}`;
}

/** 거절 화면의 로그인 이동 — 토큰은 싣지 않는다. */
export function shareLoginHref(shareId: string): string {
  return loginHref(sharedConversationPath(shareId));
}

export type ShareErrorKey = "stale" | "empty" | "tooLarge" | "notFound" | "generic";

export function shareErrorKey(err: unknown): ShareErrorKey {
  if (!(err instanceof ApiError)) return "generic";
  const code = (err.body as { error?: { code?: string } } | null)?.error?.code;
  if (code === CONVERSATION_SHARE_ERROR_CODES.PREVIEW_STALE || err.status === 409) return "stale";
  if (code === CONVERSATION_SHARE_ERROR_CODES.EMPTY) return "empty";
  if (code === CONVERSATION_SHARE_ERROR_CODES.TOO_LARGE) return "tooLarge";
  if (err.status === 404) return "notFound";
  return "generic";
}
