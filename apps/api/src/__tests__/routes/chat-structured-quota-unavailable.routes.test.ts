/**
 * POST /api/chat/structured × 쿼터 저장소 장애(QUOTA_FAIL_MODE=closed) — 실제 경로.
 *
 * 라우트 → composeStructuredAnswer(실물) → LLMClient.chat(실물) → reserveUserQuota(실물) 에서 KV 가 실패하면
 * QuotaUnavailableError 가 라우트의 자체 catch 까지 올라온다. 종전에는 이 catch 에 분기가 없어
 * 500 STRUCTURED_ERROR(Retry-After 없음)로 나갔다 — 글로벌 errorHandler·SSE 와 같은 503 SERVICE_UNAVAILABLE 이어야 한다.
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
jest.mock('../../tools/web-search/build-search-context', () => ({
    buildWebSearchContext: jest.fn(async () => ({ webSearchContext: '' })),
}));

import chatRouter from '../../routes/chat.routes';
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

describe('POST /api/chat/structured × 쿼터 저장소 장애', () => {
    it('503 SERVICE_UNAVAILABLE + Retry-After — 본문은 공개 문구, 설정 이름은 로그에만', async () => {
        const incrBy = jest.spyOn(getKeyValueStore(), 'incrBy').mockRejectedValue(new Error('kv down'));

        const res = await request(mkApp()).post('/api/chat/structured').send({ message: '안녕', userLanguage: 'ko' });

        // 실제로 쿼터 예약 단계에서 막혔는지(모델 호출 전)
        expect(incrBy).toHaveBeenCalled();
        expect(res.status).toBe(503);
        expect(res.headers['retry-after']).toBe('30');
        expect(res.body).toEqual({ error: QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.ko, code: 'SERVICE_UNAVAILABLE' });
        expect(JSON.stringify(res.body)).not.toContain(SETTING);
        // 라우트 로그에 원문(설정 이름)이 남는다 — 어느 경로에서 났는지 운영자가 알 수 있게
        expect(logged('ChatRoutes')).toContain('[structured]');
        expect(logged('ChatRoutes')).toContain(`${SETTING}=closed`);
    });
});
