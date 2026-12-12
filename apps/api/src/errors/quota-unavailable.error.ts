/**
 * QuotaUnavailableError — 쿼터 저장소(KV) 장애로 한도를 판정할 수 없을 때 (QUOTA_FAIL_MODE=closed 전용).
 * HTTP 503. 기본 모드 open 에서는 던지지 않는다(fail-open 유지).
 *
 * `message` 는 사용자에게 그대로 보여도 되는 **공개 문구**다 — 설정 이름(QUOTA_FAIL_MODE)·저장소 원인을 싣지 않는다.
 * REST errorHandler·SSE 이벤트와, 이 오류의 message 를 그대로 내보내는 다른 경로(구조화 답변·에이전트 작업 실패 사유 등)가
 * 모두 이 문구를 쓴다. 설정 이름이 든 원문은 `internalMessage` 로 내부 로그에만 남긴다.
 * 다른 언어 문구: OpenAI 호환 API 503 본문은 `QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.en`, WS 는 sockets/ws-chat-locales 의
 * `WS_ERROR_MESSAGES[lang].quotaUnavailable`(ko·en 은 아래 값과 같다).
 * @module errors/quota-unavailable.error
 */

/** 공개 문구 — 설정 이름·원인 없이 "잠시 뒤 다시" 만 알린다. ko 는 이 오류의 message(해요체), en 은 OpenAI 호환 503 본문 */
export const QUOTA_UNAVAILABLE_PUBLIC_MESSAGES = {
    ko: '사용량 한도 확인 서비스를 일시적으로 사용할 수 없어요. 잠시 후 다시 시도해 주세요.',
    en: 'The usage quota service is temporarily unavailable. Please try again shortly.',
} as const;

/** 내부 로그용 원문 — 운영자가 원인(fail-closed 설정)을 바로 알 수 있게 설정 이름을 담는다 */
const QUOTA_UNAVAILABLE_INTERNAL_MESSAGE = '쿼터 저장소를 사용할 수 없어 요청을 처리하지 못했습니다 (QUOTA_FAIL_MODE=closed)';

export class QuotaUnavailableError extends Error {
    public readonly retryAfterSeconds = 30;
    /** 내부 로그 전용 원문(설정 이름 포함) — 응답·안내에는 싣지 않는다 */
    public readonly internalMessage = QUOTA_UNAVAILABLE_INTERNAL_MESSAGE;
    constructor(cause?: unknown) {
        super(QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.ko);
        this.name = 'QuotaUnavailableError';
        if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
    }
}
