/**
 * OpenAI 호환 API(`/v1/chat/completions`)의 사용자 쿼터 오류 — OpenAI 오류 형식 `{ error: { message, type, code } }`.
 *
 * - 쿼터 초과(QuotaExceededError) → 429 + Retry-After. type·code 는 OpenAI 가 같은 상황에 쓰는 값이다:
 *   토큰 한도(시간·주·조직 월)는 토큰 rate limit(`tokens` / `rate_limit_exceeded`),
 *   비용 예산은 잔여 한도 소진(`insufficient_quota`).
 * - 쿼터 저장소 장애(QuotaUnavailableError, QUOTA_FAIL_MODE=closed) → 503 + Retry-After.
 *
 * 스트리밍은 200 헤더가 이미 나간 뒤라 상태를 바꿀 수 없어, 같은 본문을 SSE 오류 이벤트로만 싣는다.
 * 일반 경로(openai-compat.routes)와 원본 호출 모드(openai-compat-raw)가 함께 쓴다.
 * @module routes/openai-compat-quota-error
 */
import type { Response } from 'express';
import { QuotaExceededError, QUOTA_TYPE_UNIT } from '../errors/quota-exceeded.error';
import { QuotaUnavailableError } from '../errors/quota-unavailable.error';
import { createLogger } from '../utils/logger';

const log = createLogger('OpenAICompatQuota');

export interface OpenAICompatErrorBody {
    error: { message: string; type: string; code: string };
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
const QUOTA_UNAVAILABLE_SHAPE = { status: 503, type: 'server_error', code: 'quota_unavailable' } as const;

/** 사용자 쿼터 오류면 OpenAI 형식 응답 정보, 아니면 null */
export function toOpenAICompatQuotaError(error: unknown): OpenAICompatQuotaError | null {
    if (error instanceof QuotaExceededError) {
        const { type, code } = QUOTA_EXCEEDED_SHAPE[QUOTA_TYPE_UNIT[error.quotaType]];
        return {
            status: QUOTA_EXCEEDED_STATUS,
            retryAfterSeconds: error.retryAfterSeconds,
            body: { error: { message: error.message, type, code } },
        };
    }
    if (error instanceof QuotaUnavailableError) {
        const { status, type, code } = QUOTA_UNAVAILABLE_SHAPE;
        return { status, retryAfterSeconds: error.retryAfterSeconds, body: { error: { message: error.message, type, code } } };
    }
    return null;
}

/** 비스트리밍 응답 — 쿼터 오류면 상태·Retry-After·본문을 쓰고 true, 아니면 아무것도 쓰지 않고 false */
export function sendOpenAICompatQuotaError(res: Response, error: unknown): boolean {
    const quota = toOpenAICompatQuotaError(error);
    if (!quota) return false;
    log.warn(`사용자 쿼터 오류 (${quota.status}): ${quota.body.error.message}`);
    res.set('Retry-After', String(quota.retryAfterSeconds));
    res.status(quota.status).json(quota.body);
    return true;
}

/** 스트리밍 오류 이벤트 본문 — 쿼터 오류면 OpenAI 형식 본문, 아니면 null(호출부의 종전 이벤트) */
export function openAICompatQuotaEvent(error: unknown): OpenAICompatErrorBody | null {
    const quota = toOpenAICompatQuotaError(error);
    if (!quota) return null;
    log.warn(`사용자 쿼터 오류 (스트리밍, ${quota.status}): ${quota.body.error.message}`);
    return quota.body;
}
