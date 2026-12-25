/**
 * API Key 기반 Rate Limiter
 * 
 * Per-key RPM (Requests Per Minute) 제한 + TPM (Tokens Per Minute) 이중 제한
 * 모든 키 공통 단일 한도 적용 (남용 방지 — 구독 등급과 무관)
 * 
 * 표준 RateLimit 헤더 반환:
 *   RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset
 * 
 */

import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { Request, Response, NextFunction } from 'express';
import { API_KEY_LIMITS } from '../data/models/unified-database';
import { because, error as apiError, ErrorCodes } from '../utils/api-response';
import { isTPMExceeded } from './rate-limit-headers';

/**
 * API Key 인증 요청에 대한 RPM Rate Limiter
 *
 * - keyGenerator: API Key ID 기반 (인증된 경우) / IP 기반 (미인증)
 * - limit: 모든 키 공통 단일 한도 (tier 차등 제거)
 * - windowMs: 1분 (RPM)
 */
/** retry-after(초) — RPM 윈도우에서 파생. */
const API_KEY_RETRY_AFTER_SECONDS = Math.ceil(API_KEY_LIMITS.windowMs / 1000);

export const apiKeyRateLimiter = rateLimit({
    windowMs: API_KEY_LIMITS.windowMs,
    limit: (): number => API_KEY_LIMITS.rpm,

    // API Key ID 기반 분리 (키마다 독립적 카운터)
    keyGenerator: (req: Request): string => {
        if (req.apiKeyId) {
            return `apikey:${req.apiKeyId}`;
        }
        return `ip:${ipKeyGenerator(req.ip || 'unknown')}`;
    },

    // 표준 RateLimit 헤더 사용
    standardHeaders: true,
    legacyHeaders: false,

    // Rate limit 초과 시 응답
    handler: (_req: Request, res: Response): void => {
        res.status(429).json(apiError(
            ErrorCodes.RATE_LIMITED,
            'Rate limit exceeded. Please wait before making more requests.',
            {
                ...because('TOO_MANY_REQUESTS', { retryAfter: API_KEY_RETRY_AFTER_SECONDS }),
                retry_after_seconds: API_KEY_RETRY_AFTER_SECONDS,
                documentation_url: '/developer#rate-limits'
            }
        ));
    },

    // 실패한 요청도 카운트 (DDoS 방지)
    skipFailedRequests: false,
    skipSuccessfulRequests: false,
});

/**
 * TPM (Tokens Per Minute) Rate Limiter 미들웨어
 * 
 * RPM과 별도로, 토큰 소비량 기반 이중 제한을 적용합니다.
 * API Key 인증 요청에만 동작합니다.
 */
export function apiKeyTPMLimiter(req: Request, res: Response, next: NextFunction): void {
    // API Key 인증이 아닌 경우 스킵
    if (!req.apiKeyId || !req.apiKeyRecord) {
        next();
        return;
    }

    if (isTPMExceeded(req.apiKeyId)) {
        res.status(429).json(apiError(
            ErrorCodes.RATE_LIMITED,
            `Token rate limit exceeded. Maximum ${API_KEY_LIMITS.tpm.toLocaleString()} tokens per minute.`,
            {
                ...because('TOO_MANY_REQUESTS', { retryAfter: API_KEY_RETRY_AFTER_SECONDS }),
                type: 'tokens_per_minute',
                limit: API_KEY_LIMITS.tpm,
                retry_after_seconds: API_KEY_RETRY_AFTER_SECONDS,
                documentation_url: '/developer#rate-limits'
            }
        ));
        return;
    }

    next();
}
