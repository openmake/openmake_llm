/**
 * ============================================================
 * Error Handler - 통합 에러 처리 시스템
 * ============================================================
 *
 * 애플리케이션 전역의 에러를 표준화된 형식으로 처리합니다.
 * 커스텀 에러 클래스 계층과 Express 에러 미들웨어를 제공합니다.
 *
 * @module utils/error-handler
 * @description
 * - AppError: 기본 애플리케이션 에러 (상태코드, 운영 에러 여부)
 * - ValidationError (400), AuthorizationError (403), NotFoundError (404)
 * - errorHandler: Express 글로벌 에러 미들웨어 (MulterError, QuotaExceeded 통합)
 * - asyncHandler: async 라우트 핸들러 에러 캐처 래퍼
 * - notFoundHandler: 404 라우트 핸들러
 *
 * #24 연동: api-response 표준 형식 사용
 */

import { Request, Response, NextFunction } from 'express';
import type { ApiErrorReasonDetails } from '@openmake/shared-types';
import { createLogger } from './logger';
import { because, error as apiError, badRequest as apiBadRequest, ErrorCodes, ApiErrorResponse } from './api-response';
import { QuotaExceededError } from '../errors/quota-exceeded.error';
import { QuotaUnavailableError } from '../errors/quota-unavailable.error';
import { ContextOverflowError } from '../errors/context-overflow.error';
import { ProviderError, PROVIDER_ERROR_HTTP_STATUS } from '../providers/provider-errors';
import { auditSecurityEvent } from '../security/security-audit';

const logger = createLogger('ErrorHandler');

type RequestAuditUser = {
    id?: string | number;
    email?: string;
    role?: string;
};

type RequestWithAuditUser = Request & {
    user?: RequestAuditUser;
};

/** development 밖에서 알 수 없는 오류 대신 내보내는 응답 문구 (내부 오류 원문 — 테이블 이름·경로 등 — 비노출) */
const GENERIC_INTERNAL_ERROR_MESSAGE = '서버 내부 오류가 발생했습니다';

/** 로그용: 요청 본문·쿼리는 값 없이 키 이름만 남긴다 */
function keysForLog(value: unknown): string[] | undefined {
    return value && typeof value === 'object' ? Object.keys(value as Record<string, unknown>) : undefined;
}

/**
 * Base application error class
 */
export class AppError extends Error {
    public readonly statusCode: number;
    public readonly isOperational: boolean;
    public readonly code?: string;
    /** 응답의 error.details 로 그대로 나간다 — 까닭이 여럿일 때처럼 코드 하나로 모자란 것만 싣는다. 내부 정보를 넣지 않는다 */
    public readonly details?: unknown;

    constructor(
        message: string,
        statusCode: number = 500,
        isOperational: boolean = true,
        code?: string,
        details?: unknown
    ) {
        super(message);
        this.statusCode = statusCode;
        this.isOperational = isOperational;
        this.code = code;
        this.details = details;
        
        Object.setPrototypeOf(this, new.target.prototype);
        Error.captureStackTrace(this, this.constructor);
    }
}

/**
 * Validation error (400)
 */
export class ValidationError extends AppError {
    constructor(message: string) {
        super(message, 400, true, 'VALIDATION_ERROR');
    }
}

/**
 * Authorization error (403)
 */
export class AuthorizationError extends AppError {
    constructor(message?: string, details: ApiErrorReasonDetails | undefined = message === undefined ? because('ACCESS_DENIED') : undefined) {
        super(message ?? '권한이 없습니다', 403, true, 'AUTHORIZATION_ERROR', details);
    }
}

/**
 * Not found error (404)
 */
class NotFoundError extends AppError {
    constructor(message: string = '리소스를 찾을 수 없습니다') {
        super(message, 404, true, 'NOT_FOUND');
    }
}

/**
 * Format error for response (#24 연동: 표준 ApiErrorResponse 형식)
 */
function formatError(err: Error, includeStack: boolean, exposeMessage: boolean): ApiErrorResponse & { stack?: string } {
    const code = err instanceof AppError && err.code 
        ? err.code 
        : ErrorCodes.INTERNAL_ERROR;
    
    const message = exposeMessage || err instanceof AppError ? err.message : GENERIC_INTERNAL_ERROR_MESSAGE;
    const response = apiError(code, message, err instanceof AppError ? err.details : undefined);
    
    if (includeStack && err.stack) {
        return { ...response, stack: err.stack };
    }

    return response;
}

/**
 * Global error handler middleware
 * Must be registered LAST after all routes
 * 
 * ⚙️ Phase 3 통합 2026-02-07:
 *   - MulterError (파일 업로드) 처리 통합
 *   - QuotaExceededError (API 할당량) 처리 통합
 *   - server.ts 인라인 핸들러 + middlewares/index.ts globalErrorHandler 제거 → 이 함수로 단일화
 * 
 * #24 연동: 표준 API 응답 형식 적용
 */
export function errorHandler(
    err: Error & { code?: string; status?: number; statusCode?: number; name?: string },
    req: Request,
    res: Response,
    _next: NextFunction
): void {
    // ── QuotaExceededError → 429 ──
    if (err instanceof QuotaExceededError) {
        logger.warn(`Quota exceeded: ${err.message}`, { path: req.path });
        res.set('Retry-After', String(err.retryAfterSeconds));
        res.status(429).json(apiError(ErrorCodes.RATE_LIMITED, err.message, {
            ...because('QUOTA_EXCEEDED'),
            quotaType: err.quotaType,
            used: err.used,
            limit: err.limit,
            retryAfter: err.retryAfterSeconds,
            ...(err.approvalRequestId ? { approvalRequestId: err.approvalRequestId } : {}),
        }));
        return;
    }

    // ── QuotaUnavailableError → 503 (QUOTA_FAIL_MODE=closed) — 응답은 공개 문구(message), 설정 이름이 든 원문은 로그에만 ──
    if (err instanceof QuotaUnavailableError) {
        logger.error(`Quota store unavailable: ${err.internalMessage}`, { path: req.path });
        res.set('Retry-After', String(err.retryAfterSeconds));
        res.status(503).json(apiError(ErrorCodes.SERVICE_UNAVAILABLE, err.message, { retryAfter: err.retryAfterSeconds }));
        return;
    }

    // ── ContextOverflowError → 413 (PR #98 model-pool 안전망 3단계) ──
    if (err instanceof ContextOverflowError) {
        logger.warn(`Context overflow: input=${err.inputTokens} limit=${err.limitTokens}`, { path: req.path });
        const auditUser = (req as RequestWithAuditUser).user;
        // Audit + 자동 alert (CRITICAL_ACTIONS whitelist 매칭 — PR #84 패턴)
        void (async () => {
            try {
                const { getAuditService } = await import('../services/AuditService');
                await getAuditService().logAudit({
                    action: 'chat.context_overflow',
                    userId: auditUser?.id ? String(auditUser.id) : undefined,
                    resourceType: 'chat',
                    details: { inputTokens: err.inputTokens, limitTokens: err.limitTokens, path: req.path },
                    ipAddress: req.ip,
                    userAgent: req.headers['user-agent'],
                    actor: {
                        email: auditUser?.email,
                        role: auditUser?.role,
                    },
                });
            } catch (e) { logger.warn('[audit] chat.context_overflow 기록 실패:', e); }
        })();
        res.status(413).json(apiError(ErrorCodes.PAYLOAD_TOO_LARGE, err.message, {
            inputTokens: err.inputTokens,
            limitTokens: err.limitTokens,
        }));
        return;
    }

    // ── Multer: 파일 크기 초과 → 413 ──
    if (err.code === 'LIMIT_FILE_SIZE') {
        logger.warn(`File size limit exceeded: ${req.path}`);
        res.status(413).json(apiError(ErrorCodes.PAYLOAD_TOO_LARGE, '파일 크기가 너무 큽니다 (최대 100MB)'));
        return;
    }

    // ── ProviderError → 코드별 상태(정책 차단 403·잔액 402 등), code 는 ProviderErrorCode 그대로 ──
    if (err instanceof ProviderError) {
        logger.warn(`Provider error ${err.code}: ${err.message}`, { path: req.path });
        res.status(PROVIDER_ERROR_HTTP_STATUS[err.code] ?? 502).json(apiError(err.code, err.message));
        return;
    }

    // ── Multer: 기타 업로드 오류 → 400 ──
    if (err.name === 'MulterError') {
        logger.warn(`Multer error: ${err.message}`, { path: req.path });
        res.status(400).json(apiBadRequest(`업로드 오류: ${err.message}`));
        return;
    }

    // ── AppError (커스텀 에러 계층) ──
    if (err instanceof AppError) {
        logger.error(`[${req.method}] ${req.path}: ${err.message}`, {
            stack: err.stack,
            code: err.code,
        });
        // 인가 거부(403) 감사(S10) — fire-and-forget, 응답 코드·본문은 그대로.
        if (err.statusCode === 403) {
            void auditSecurityEvent({
                action: 'security.authz_denied',
                userId: (req as RequestWithAuditUser).user?.id,
                resourceType: 'http',
                resourceId: `${req.method} ${req.path}`,
                details: { code: err.code, message: err.message },
                ipAddress: req.ip,
                userAgent: req.headers['user-agent'],
            }).catch(() => undefined);
        }
        // NOTE: Use process.env.NODE_ENV directly (not getConfig()) because
        // NODE_ENV can change at runtime in test environments
        const includeStack = process.env.NODE_ENV === 'development';
        res.status(err.statusCode).json(formatError(err, includeStack, includeStack));
        return;
    }

    // ── 기타 알 수 없는 에러 → 500 ──
    logger.error(`[${req.method}] ${req.path}: ${err.message}`, {
        stack: err.stack,
        bodyKeys: keysForLog(req.body),
        queryKeys: keysForLog(req.query)
    });

    const statusCode = err.status || err.statusCode || 500;
    // NOTE: Use process.env.NODE_ENV directly (not getConfig()) because
    // NODE_ENV can change at runtime in test environments
    const includeStack = process.env.NODE_ENV === 'development';
    // 클라이언트 오류(4xx — body-parser 의 잘못된 JSON·본문 초과 등)는 문구를 유지하고, 5xx 만 development 밖에서 고정 문구
    const exposeMessage = includeStack || statusCode < 500;
    res.status(statusCode).json(formatError(err, includeStack, exposeMessage));
}

/**
 * Async handler wrapper to catch async errors
 * Wraps async route handlers to forward errors to error middleware
 */
export function asyncHandler(
    fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) {
    return (req: Request, res: Response, next: NextFunction): void => {
        Promise.resolve(fn(req, res, next)).catch(next);
    };
}

/**
 * Not found handler for undefined routes
 */
export function notFoundHandler(req: Request, res: Response, next: NextFunction): void {
    next(new NotFoundError(`Route not found: ${req.method} ${req.path}`));
}
