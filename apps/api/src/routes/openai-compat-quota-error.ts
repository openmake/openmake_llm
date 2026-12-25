/**
 * OpenAI 호환 API(`/v1/chat/completions`)의 사용자 쿼터 오류 — OpenAI 오류 형식 `{ error: { message, type, code } }` 에
 * REST 오류와 같은 `details`(까닭 코드·남은 초)를 더한다. 스트리밍 도중의 오류에는 Retry-After 머리말이 없어 여기에만 남은 초가 있다.
 *
 * - 쿼터 초과(QuotaExceededError) → 429 + Retry-After. type·code 는 OpenAI 가 같은 상황에 쓰는 값이다:
 *   토큰 한도(시간·주·조직 월)는 토큰 rate limit(`tokens` / `rate_limit_exceeded`),
 *   비용 예산은 잔여 한도 소진(`insufficient_quota`).
 * - 쿼터 저장소 장애(QuotaUnavailableError, QUOTA_FAIL_MODE=closed) → 503 + Retry-After. 외부 클라이언트에는
 *   설정 이름이 없는 공개 문구(영문 — REST·SSE·WS 의 공개 문구와 같은 뜻)를 내고, 원문은 내부 로그에만 남긴다.
 *
 * 스트리밍은 헤더(첫 청크) 전에 이미 소진된 한도를 검사해 429·503 으로 낸다(rejectExhaustedQuotaBeforeStream).
 * 헤더가 나간 뒤 생기는 초과는 상태를 바꿀 수 없어 같은 본문을 SSE 오류 이벤트로만 싣는다.
 * 일반 경로(openai-compat.routes)와 원본 호출 모드(openai-compat-raw)가 함께 쓴다.
 * @module routes/openai-compat-quota-error
 */
import type { Response } from 'express';
import type { ApiErrorReasonDetails } from '@openmake/shared-types';
import { QuotaExceededError, QUOTA_TYPE_UNIT } from '../errors/quota-exceeded.error';
import { QuotaUnavailableError, QUOTA_UNAVAILABLE_PUBLIC_MESSAGES } from '../errors/quota-unavailable.error';
import { assertUserQuotaAvailable } from '../llm/user-quota';
import { getConfig } from '../config';
import { createLogger } from '../utils/logger';
import { quotaExceededDetails } from '../utils/quota-error-details';

const log = createLogger('OpenAICompatQuota');

export interface OpenAICompatErrorBody {
    error: { message: string; type: string; code: string; details?: ApiErrorReasonDetails | { retryAfter: number } };
}

export interface OpenAICompatQuotaError {
    status: number;
    retryAfterSeconds: number;
    body: OpenAICompatErrorBody;
}

/** used·limit 단위별 OpenAI type·code */
const QUOTA_EXCEEDED_SHAPE: Record<'tokens' | 'usd_micros', { type: string; code: string }> = {
    tokens: { type: 'tokens', code: 'rate_limit_exceeded' },
    usd_micros: { type: 'insufficient_quota', code: 'insufficient_quota' },
};
const QUOTA_EXCEEDED_STATUS = 429;
/** 저장소 장애 — 공개 문구에는 설정 이름(QUOTA_FAIL_MODE)을 싣지 않는다 */
const QUOTA_UNAVAILABLE_SHAPE = {
    status: 503,
    type: 'server_error',
    code: 'quota_unavailable',
    message: QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.en,
} as const;

/** 내부 로그 문구 — 저장소 장애는 설정 이름이 든 원문(공개 문구인 message 가 아니라) */
function quotaLogText(error: unknown): string {
    return error instanceof QuotaUnavailableError ? error.internalMessage : (error as Error).message;
}

/** 사용자 쿼터 오류면 OpenAI 형식 응답 정보, 아니면 null */
export function toOpenAICompatQuotaError(error: unknown): OpenAICompatQuotaError | null {
    if (error instanceof QuotaExceededError) {
        const { type, code } = QUOTA_EXCEEDED_SHAPE[QUOTA_TYPE_UNIT[error.quotaType]];
        return {
            status: QUOTA_EXCEEDED_STATUS,
            retryAfterSeconds: error.retryAfterSeconds,
            body: { error: { message: error.message, type, code, details: quotaExceededDetails(error) } },
        };
    }
    if (error instanceof QuotaUnavailableError) {
        const { status, type, code, message } = QUOTA_UNAVAILABLE_SHAPE;
        return { status, retryAfterSeconds: error.retryAfterSeconds, body: { error: { message, type, code, details: { retryAfter: error.retryAfterSeconds } } } };
    }
    return null;
}

/** 비스트리밍 응답 — 쿼터 오류면 상태·Retry-After·본문을 쓰고 true, 아니면 아무것도 쓰지 않고 false */
export function sendOpenAICompatQuotaError(res: Response, error: unknown): boolean {
    const quota = toOpenAICompatQuotaError(error);
    if (!quota) return false;
    log.warn(`사용자 쿼터 오류 (${quota.status}): ${quotaLogText(error)}`); // 원문(설정 이름 포함)은 내부 로그에만
    res.set('Retry-After', String(quota.retryAfterSeconds));
    res.status(quota.status).json(quota.body);
    return true;
}

/** 스트리밍 오류 이벤트 본문 — 쿼터 오류면 OpenAI 형식 본문, 아니면 null(호출부의 종전 이벤트) */
export function openAICompatQuotaEvent(error: unknown): OpenAICompatErrorBody | null {
    const quota = toOpenAICompatQuotaError(error);
    if (!quota) return null;
    log.warn(`사용자 쿼터 오류 (스트리밍, ${quota.status}): ${quotaLogText(error)}`);
    return quota.body;
}

/**
 * 스트리밍 시작(헤더·첫 청크) 전 사용자 쿼터 검사 — 이미 소진된 한도는 429, 저장소 장애(closed)는 503 으로 응답하고 true.
 * 예약하지 않는다(누적치만 판정 — 실제 예약은 종전대로 LLMClient 가 한 번). 이 요청분까지 더해 넘는 경우는
 * 헤더가 나간 뒤 예약에서 걸려 종전처럼 오류 이벤트가 된다.
 * 검사하지 않는 경우: 비인증·외부 BYOK 모델(쿼터 면제), 채팅 파이프라인의 강등(QUOTA_EXCEEDED_ACTION=degrade) —
 * 대체 모델이 답할 수 있어 판단을 파이프라인에 맡긴다.
 */
export async function rejectExhaustedQuotaBeforeStream(
    res: Response,
    opts: { userId: string | null | undefined; localModel: boolean; degradable: boolean },
): Promise<boolean> {
    if (!opts.userId || !opts.localModel) return false;
    if (opts.degradable && getConfig().quotaExceededAction === 'degrade') return false;
    try {
        await assertUserQuotaAvailable(opts.userId, Date.now());
        return false;
    } catch (error) {
        if (sendOpenAICompatQuotaError(res, error)) return true;
        throw error;
    }
}
