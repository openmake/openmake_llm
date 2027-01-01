/**
 * POST /api/chat/structured × 사용자 쿼터 — 실제 경로.
 *
 * 라우트 → composeStructuredAnswer(실물) → LLMClient.chat(실물) → reserveUserQuota(실물) 에서 나는 쿼터 오류는
 * 라우트의 자체 catch 가 다시 던지고 글로벌 errorHandler 가 응답한다 — REST /api/chat 과 같은 상태·Retry-After 헤더·
 * 본문 error.details.retryAfter(초). 종전에는 자체 catch 가 { error, code } 만 보내 본문에 다시 시도 시점이 없었다.
 * - 쿼터 저장소 장애(QUOTA_FAIL_MODE=closed, KV 실패) → 503 SERVICE_UNAVAILABLE
 * - 시간 한도 초과 → 429 RATE_LIMITED, retryAfter = 다음 정시(UTC)까지 남은 초
 * 모델 호출(HTTP)은 예약 단계에서 막히므로 나가지 않는다.
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import request from 'supertest';

const mockLog = jest.fn();
jest.mock('../../utils/logger', () => {
    const actual = jest.requireActual('../../utils/logger');
    return {
        ...actual,
        createLogger: (category: string) => {
            const l = actual.createLogger(category);
            return { ...l, error: (...a: unknown[]) => { mockLog(category, ...a); } };
        },
    };
});
jest.mock('../../services/org/membership-cache', () => ({ budgetedOrgsFor: async () => [], clearOrgMembershipCache: () => undefined, activeOrgFor: async () => null }));
// 승인 grants 는 DB 조회 — 0 으로 둔다
jest.mock('../../services/cost/quota-grants', () => ({ ...jest.requireActual('../../services/cost/quota-grants'), grantsFor: async () => 0 }));
jest.mock('../../tools/web-search/build-search-context', () => ({
    buildWebSearchContext: jest.fn(async () => ({ webSearchContext: '' })),
}));

import chatRouter from '../../routes/chat.routes';
import { errorHandler } from '../../utils/error-handler';
import { QUOTA_UNAVAILABLE_PUBLIC_MESSAGES } from '../../errors/quota-unavailable.error';
import { getKeyValueStore, resetKeyValueStoreForTests } from '../../storage';
import { resetConfig } from '../../config/env';

const SETTING = 'QUOTA_FAIL_MODE';
const ORIGINAL_ENV = { ...process.env };

/** mockLog 호출 중 category 의 것을 한 문자열로 */
const logged = (category: string): string =>
    mockLog.mock.calls.filter((c) => c[0] === category).map((c) => c.slice(1).map(String).join(' ')).join('\n');

/** 로그인 사용자(영속 user id)로 부른다 — 게스트는 쿼터 예약을 건너뛴다 */
const mkApp = () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        (req as unknown as { user: { id: number; role: string } }).user = { id: 7, role: 'user' };
        next();
    });
    app.use('/api/chat', chatRouter);
    app.use(errorHandler); // 운영과 같이 마지막에
    return app;
};

beforeEach(() => {
    mockLog.mockClear();
    process.env.STORAGE_BACKEND = 'memory';
    process.env.LLM_HOURLY_TOKEN_LIMIT = '1000000';
    process.env.LLM_WEEKLY_TOKEN_LIMIT = '5000000';
    process.env.QUOTA_FAIL_MODE = 'closed';
    resetConfig(); resetKeyValueStoreForTests();
});
afterEach(() => { process.env = { ...ORIGINAL_ENV }; resetConfig(); resetKeyValueStoreForTests(); jest.restoreAllMocks(); });

describe('POST /api/chat/structured × 사용자 쿼터', () => {
    it('저장소 장애: 503 SERVICE_UNAVAILABLE + Retry-After·본문 retryAfter — 본문은 공개 문구, 설정 이름은 로그에만', async () => {
        const increase = jest.spyOn(getKeyValueStore(), 'incrByMany').mockRejectedValue(new Error('kv down'));

        const res = await request(mkApp()).post('/api/chat/structured').send({ message: '안녕', userLanguage: 'ko' });

        // 실제로 쿼터 예약 단계에서 막혔는지(모델 호출 전)
        expect(increase).toHaveBeenCalled();
        expect(res.status).toBe(503);
        expect(res.headers['retry-after']).toBe('30');
        expect(res.body.success).toBe(false);
        expect(res.body.error).toEqual({
            code: 'SERVICE_UNAVAILABLE',
            message: QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.ko,
            details: { retryAfter: 30 },
        });
        expect(JSON.stringify(res.body)).not.toContain(SETTING);
        // 원문(설정 이름)은 errorHandler 로그에 경로와 함께 남는다 — 어느 경로에서 났는지 운영자가 알 수 있게
        expect(logged('ErrorHandler')).toContain(`${SETTING}=closed`);
        expect(mockLog.mock.calls.find((c) => c[0] === 'ErrorHandler')?.[2]).toEqual({ path: '/api/chat/structured' });
    });

    it('시간 한도 초과: 429 RATE_LIMITED + Retry-After·본문 retryAfter = 다음 정시까지 남은 초', async () => {
        process.env.LLM_HOURLY_TOKEN_LIMIT = '1';
        resetConfig();
        jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 5, 10, 45, 0)); // 11:00 UTC 까지 15분
        const increase = jest.spyOn(getKeyValueStore(), 'incrByMany');

        const res = await request(mkApp()).post('/api/chat/structured').send({ message: '안녕', userLanguage: 'ko' });

        expect(increase).toHaveBeenCalled();
        expect(res.status).toBe(429);
        expect(res.headers['retry-after']).toBe('900');
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe('RATE_LIMITED');
        expect(res.body.error.details).toMatchObject({ quotaType: 'hourly', limit: 1, retryAfter: 900 });
    });
});
