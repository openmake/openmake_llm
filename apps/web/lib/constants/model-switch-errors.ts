/**
 * @module lib/constants/model-switch-errors
 * @description 오류 안내의 "다른 모델로"(시안 L14)를 보일 오류 — WS `error.errorType` 기준.
 * 외부 제공자 오류의 errorType 은 서버 ProviderErrorCode 의 소문자다(apps/api sockets/ws-chat-errors). 서버 코드는 모두 아래
 * 두 표 중 한 곳에 있어야 한다(apps/api/src/__tests__/web/model-switch-errors.test.ts 가 확인 — 새 코드가 생기면 고르게 된다).
 * 표에 없는 값(errorType 없는 일반 오류 · 요청 거절 등)은 보이지 않는다. 손님에게는 보이지 않는다(입력창 모델 칩과 같다 — MessageList).
 */

/** 다른 모델이면 나아질 수 있는 오류 — 그 모델의 키 · 플랜 · 접근 · 상태 문제이거나 제공자 쪽 장애 */
export const MODEL_SWITCH_ERROR_TYPES = [
  "missing_api_key",
  "api_key_disabled",
  "invalid_api_key",
  "insufficient_credit",
  "subscription_required",
  "model_access_restricted",
  "model_not_found",
  "invalid_model_id",
  "not_supported",
  "upstream_error",
  "upstream_timeout",
] as const;

/**
 * 모델과 무관해 보이지 않는 오류.
 * - quota_exceeded: 내 사용량 한도(QuotaExceededError)와 제공자 한도(QUOTA_EXCEEDED)가 같은 값으로 온다 — 구분할 수 없어 한도 쪽으로 본다
 * - context_too_large: 입력(대화)이 너무 길다 — 모델을 바꿔도 같은 대화를 보낸다
 * - quota_unavailable: 사용량 저장소 장애(서버 쪽)
 * - guest_not_allowed: 로그인이 필요한 모델 — 손님은 모델을 고르지 않는다(입력창 모델 칩도 잠금), 로그인이 해결이다
 */
export const MODEL_SWITCH_EXCLUDED_ERROR_TYPES = ["quota_exceeded", "context_too_large", "quota_unavailable", "guest_not_allowed"] as const;

const SWITCHABLE: ReadonlySet<string> = new Set(MODEL_SWITCH_ERROR_TYPES);

/** 이 오류에 "다른 모델로" 를 보이는가 */
export function canSwitchModelFor(errorType: string | undefined): boolean {
  return !!errorType && SWITCHABLE.has(errorType);
}
