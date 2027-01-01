/**
 * ⚙️ Phase 3: DB 쿼리 재시도 래퍼
 * 일시적 연결 오류(ETIMEDOUT, ECONNREFUSED, ECONNRESET)에 대한 자동 재시도
 * 
 * @module data/retry-wrapper
 * @since 2026-02-07
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createLogger } from '../utils/logger';
import { RETRY_DEFAULTS } from '../config/runtime-limits';

const logger = createLogger('RetryWrapper');

const kindsOnly = new AsyncLocalStorage<true>();

/**
 * fn 이 하는 DB 작업의 재시도 로그에 오류의 글 대신 종류(오류 코드나 이름)만 남긴다.
 * 오류의 글에 로그에 남기지 않기로 한 값이 섞일 수 있는 경로가 쓴다. fn 이 기다리지 않고 시작해 둔 작업에도 이어진다.
 */
export function withErrorKindsOnly<T>(fn: () => T): T {
    return kindsOnly.run(true, fn);
}

/** 로그에 적을 오류. 코드는 이 파일이 아는 것만 적는다 */
function errorForLog(err: unknown): string {
    if (!kindsOnly.getStore()) return err instanceof Error ? err.message : String(err);
    const code = (err as { code?: unknown } | null | undefined)?.code;
    if (typeof code === 'string' && RETRYABLE_ERROR_CODES.has(code)) return code;
    return err instanceof Error ? err.name : typeof err;
}

/** 재시도 가능한 PostgreSQL 에러 코드 */
const RETRYABLE_ERROR_CODES = new Set([
    'ETIMEDOUT',
    'ECONNREFUSED',
    'ECONNRESET',
    'EPIPE',
    '57P01',     // admin_shutdown
    '57P02',     // crash_shutdown
    '57P03',     // cannot_connect_now
    '08000',     // connection_exception
    '08003',     // connection_does_not_exist
    '08006',     // connection_failure
    '40001',     // serialization_failure (deadlock 재시도)
    '40P01',     // deadlock_detected
]);

/**
 * 재시도 가능한 code 없는 에러 메시지 — pg-pool 연결 timeout 문구(라이브러리 고정 문구).
 * pg-pool 은 연결 timeout 을 `code` 없는 일반 Error 로 던지므로 메시지로만 구분할 수 있다.
 */
const RETRYABLE_MESSAGE_PATTERNS: readonly RegExp[] = [
    /^timeout exceeded when trying to connect$/,
    /^Connection terminated due to connection timeout$/,
];

/**
 * 에러가 재시도 가능한지 판단
 */
function isRetryableError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;

    const error = err as Record<string, unknown>;

    // Node.js 네트워크 에러 코드
    if (typeof error.code === 'string' && RETRYABLE_ERROR_CODES.has(error.code)) {
        return true;
    }

    // PostgreSQL 에러 코드 (error.code가 5자리 문자열인 경우)
    if (typeof error.code === 'string' && error.code.length === 5 && RETRYABLE_ERROR_CODES.has(error.code)) {
        return true;
    }

    // code 없는 pg-pool 연결 timeout 에러
    if (error.code === undefined && typeof error.message === 'string'
        && RETRYABLE_MESSAGE_PATTERNS.some(pattern => pattern.test(error.message as string))) {
        return true;
    }

    return false;
}

/**
 * 재시도 래퍼 옵션
 */
interface RetryOptions {
    /** 최대 재시도 횟수 (기본값: 3) */
    maxRetries?: number;
    /** 초기 대기 시간(ms) — 지수 백오프 적용 (기본값: 500) */
    baseDelayMs?: number;
    /** 최대 대기 시간(ms) (기본값: 5000) */
    maxDelayMs?: number;
    /** 작업 설명 (로그용) */
    operation?: string;
}

/**
 * DB 쿼리를 재시도 가능하게 래핑
 * 
 * 일시적 연결 오류 시 지수 백오프로 자동 재시도합니다.
 * 재시도 불가능한 에러(SQL 구문 오류, 제약 조건 위반 등)는 즉시 throw합니다.
 * 
 * @example
 * ```typescript
 * const result = await withRetry(
 *   () => pool.query('SELECT * FROM users WHERE id = $1', [userId]),
 *   { operation: 'getUserById', maxRetries: 3 }
 * );
 * ```
 */
export async function withRetry<T>(
    fn: () => Promise<T>,
    options: RetryOptions = {}
): Promise<T> {
    const {
        maxRetries = RETRY_DEFAULTS.MAX_RETRIES,
        baseDelayMs = RETRY_DEFAULTS.BASE_DELAY_MS,
        maxDelayMs = RETRY_DEFAULTS.MAX_DELAY_MS,
        operation = 'unknown',
    } = options;

    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const startTime = Date.now();
        try {
            const result = await fn();
            const duration = Date.now() - startTime;
            
            // 성공 로그 (첫 시도가 아닌 경우만 또는 특정 시간 초과 시 상세 로깅 가능)
            if (attempt > 0) {
                logger.info(`[Retry] 쿼리 성공: ${operation} (시도: ${attempt + 1}/${maxRetries + 1}, 소요시간: ${duration}ms)`);
            } else if (duration > RETRY_DEFAULTS.SLOW_QUERY_WARN_MS) {
                logger.warn(`[Performance] 느린 쿼리 감지: ${operation} (${duration}ms)`);
            } else {
                logger.debug(`[Performance] 쿼리 완료: ${operation} (${duration}ms)`);
            }

            return result;
        } catch (err) {
            const duration = Date.now() - startTime;
            lastError = err;

            // 마지막 시도였으면 throw
            if (attempt >= maxRetries) {
                logger.error(`[Performance] 쿼리 최종 실패: ${operation} (총 ${attempt + 1}회 시도, 마지막 시도 소요시간: ${duration}ms)`);
                break;
            }

            // 재시도 불가능한 에러면 즉시 throw
            if (!isRetryableError(err)) {
                throw err;
            }

            // 지수 백오프 + jitter
            const delay = Math.min(
                baseDelayMs * Math.pow(2, attempt) + Math.random() * RETRY_DEFAULTS.JITTER_MAX_MS,
                maxDelayMs
            );

            logger.warn(
                `[${operation}] 재시도 ${attempt + 1}/${maxRetries} (${delay.toFixed(0)}ms 후)`,
                { error: errorForLog(err) }
            );

            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }

    throw lastError;
}

/**
 * 트랜잭션 래퍼
 * 
 * BEGIN → 작업 → COMMIT (실패 시 ROLLBACK) 패턴을 추상화합니다.
 * Pool에서 client를 가져와 트랜잭션 블록을 실행합니다.
 * 
 * @example
 * ```typescript
 * import { Pool } from 'pg';
 * 
 * await withTransaction(pool, async (client) => {
 *   await client.query('INSERT INTO users ...', [...]);
 *   await client.query('INSERT INTO user_settings ...', [...]);
 * });
 * ```
 */
export async function withTransaction<T>(
    pool: { connect: () => Promise<TransactionClient> },
    fn: (client: TransactionClient) => Promise<T>
): Promise<T> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        // ROLLBACK 자체가 실패(연결 사망 등)해도 원본 에러를 가리지 않도록 격리한다.
        try {
            await client.query('ROLLBACK');
        } catch (rollbackErr) {
            logger.warn(
                `[Transaction] ROLLBACK 실패 — 원본 에러 유지: ${errorForLog(rollbackErr)}`,
            );
        }
        throw err;
    } finally {
        client.release();
    }
}

/**
 * pg Client 인터페이스 (트랜잭션용)
 * pg.PoolClient의 서브셋
 */
export interface TransactionClient {
    query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
    release(): void;
}
