/**
 * 쿼터 저장소 장애(QuotaUnavailableError, QUOTA_FAIL_MODE=closed)의 사용자 문구 — 설정 이름을 내보내지 않는다.
 * - 오류의 message 는 공개 문구(REST errorHandler·SSE·message 를 그대로 내보내는 다른 경로가 쓴다)
 * - 설정 이름이 든 원문(internalMessage)은 내부 로그에만: 던지는 지점(user-quota)·REST errorHandler
 * - 공개 문구는 OpenAI 호환 503 본문(영문)과 같은 뜻 — ko·en 한 곳(QUOTA_UNAVAILABLE_PUBLIC_MESSAGES)
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';

const mockLog = jest.fn();
jest.mock('../utils/logger', () => {
    const actual = jest.requireActual('../utils/logger');
    return {
        ...actual,
        createLogger: (category: string) => {
            const l = actual.createLogger(category);
            return { ...l, error: (...a: unknown[]) => { mockLog(category, ...a); } };
        },
    };
});
jest.mock('../services/org/membership-cache', () => ({ budgetedOrgsFor: async () => [], clearOrgMembershipCache: () => undefined, activeOrgFor: async () => null }));

import { QuotaUnavailableError, QUOTA_UNAVAILABLE_PUBLIC_MESSAGES } from '../errors/quota-unavailable.error';
import { errorHandler } from '../utils/error-handler';
import { reserveUserQuota, checkUserQuota } from '../llm/user-quota';
import { toOpenAICompatQuotaError } from '../routes/openai-compat-quota-error';
import { getKeyValueStore, resetKeyValueStoreForTests } from '../storage';
import { resetConfig } from '../config/env';

const SETTING = 'QUOTA_FAIL_MODE';
const ORIGINAL_ENV = { ...process.env };
const NOW = 1_700_000_000_000;

/** mockLog 호출 중 category 의 것을 한 문자열로 */
const logged = (category: string): string =>
    mockLog.mock.calls.filter((c) => c[0] === category).map((c) => c.slice(1).map(String).join(' ')).join('\n');

beforeEach(() => {
    mockLog.mockClear();
    process.env.STORAGE_BACKEND = 'memory';
    process.env.LLM_HOURLY_TOKEN_LIMIT = '1000';
    process.env.LLM_WEEKLY_TOKEN_LIMIT = '5000';
    process.env.QUOTA_FAIL_MODE = 'closed';
    resetConfig(); resetKeyValueStoreForTests();
});
afterEach(() => { process.env = { ...ORIGINAL_ENV }; resetConfig(); resetKeyValueStoreForTests(); jest.restoreAllMocks(); });

describe('QuotaUnavailableError 문구', () => {
    it('message 는 설정 이름이 없는 공개 문구, 원문(설정 이름)은 internalMessage 에만', () => {
        const cause = new Error('redis down');
        const err = new QuotaUnavailableError(cause);
        expect(err.message).toBe(QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.ko);
        expect(err.message).not.toContain(SETTING);
        expect(err.message).not.toContain('redis');
        expect(err.internalMessage).toContain(`${SETTING}=closed`);
        expect((err as { cause?: unknown }).cause).toBe(cause);
        expect(err.retryAfterSeconds).toBe(30);
    });

    it('어느 언어의 공개 문구에도 설정 이름이 없다', () => {
        for (const m of Object.values(QUOTA_UNAVAILABLE_PUBLIC_MESSAGES)) {
            expect(m.trim()).not.toBe('');
            expect(m).not.toContain(SETTING);
        }
    });

    it('OpenAI 호환 503 본문은 같은 공개 문구의 영문', () => {
        const quota = toOpenAICompatQuotaError(new QuotaUnavailableError());
        expect(quota?.status).toBe(503);
        expect(quota?.body.error.message).toBe(QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.en);
    });
});

describe('REST 글로벌 errorHandler × QuotaUnavailableError', () => {
    function mockRes() {
        const res: Partial<Response> & { statusCode?: number; body?: unknown; headers: Record<string, string> } = { headers: {} };
        res.status = jest.fn((code: number) => { res.statusCode = code; return res as Response; }) as unknown as Response['status'];
        res.json = jest.fn((body: unknown) => { res.body = body; return res as Response; }) as unknown as Response['json'];
        res.set = jest.fn((k: string, v: string) => { res.headers[k] = v; return res as Response; }) as unknown as Response['set'];
        return res as Response & { statusCode?: number; body?: { error?: { code?: string; message?: string; details?: unknown } }; headers: Record<string, string> };
    }

    it('503 SERVICE_UNAVAILABLE + Retry-After — 본문은 공개 문구, 설정 이름은 로그에만', () => {
        const res = mockRes();
        errorHandler(new QuotaUnavailableError(new Error('redis down')), { path: '/api/chat' } as Request, res, jest.fn() as NextFunction);
        expect(res.statusCode).toBe(503);
        expect(res.headers['Retry-After']).toBe('30');
        expect(res.body?.error?.code).toBe('SERVICE_UNAVAILABLE');
        expect(res.body?.error?.message).toBe(QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.ko);
        expect(JSON.stringify(res.body)).not.toContain(SETTING);
        expect(logged('ErrorHandler')).toContain(`${SETTING}=closed`);
    });
});

describe('던지는 지점(user-quota)의 내부 로그', () => {
    it('reserveUserQuota 저장소 장애: 던지는 오류는 공개 문구, 로그에는 원문(설정 이름)과 원인', async () => {
        jest.spyOn(getKeyValueStore(), 'incrByMany').mockRejectedValue(new Error('kv down'));
        const err = await reserveUserQuota('u1', 10, NOW).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(QuotaUnavailableError);
        expect((err as Error).message).not.toContain(SETTING);
        expect(logged('UserQuota')).toContain(`${SETTING}=closed`);
        expect(logged('UserQuota')).toContain('kv down');
    });

    it('checkUserQuota 저장소 장애도 같다', async () => {
        jest.spyOn(getKeyValueStore(), 'get').mockRejectedValue(new Error('kv down'));
        const err = await checkUserQuota('u1', NOW).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(QuotaUnavailableError);
        expect((err as Error).message).not.toContain(SETTING);
        expect(logged('UserQuota')).toContain(`${SETTING}=closed`);
    });
});
