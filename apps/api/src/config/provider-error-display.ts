/**
 * provider 오류를 화면에 보일 때의 정리 규칙 (모델 배정 거절 문구 등).
 *
 * @module config/provider-error-display
 */

/** 화면에 싣는 오류 사유 상한(글자). 긴 HTML·JSON 본문이 응답을 부풀리지 않게 하되, 이유는 다 보이게 한다 */
export const PROVIDER_ERROR_REASON_MAX_CHARS = 400;

/** 상한을 넘을 때 낱말 중간을 피하려고 되돌아가 볼 최대 글자 수 */
export const PROVIDER_ERROR_WORD_BACKTRACK_CHARS = 20;

/**
 * 게이트웨이가 원문 앞뒤에 붙이는 표시 — 이유가 아니라 상한만 차지한다 (2026-11-30 staging 실측):
 *   `403 litellm.APIError: APIError: OpenAIException - Error code: 403\n\nLiteLLM: model group '…' failed with …`
 */
export const GATEWAY_ERROR_NOISE_PATTERNS: readonly RegExp[] = [
    /\n\s*LiteLLM: model group [\s\S]*$/i,
    /\n\s*Received Model Group=[\s\S]*$/i,
    /\blitellm\.\w+:\s*(?:\w+Error:\s*)?(?:\w+Exception\s*-\s*)?/gi,
];
