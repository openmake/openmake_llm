/**
 * 쿼터 초과의 Retry-After = 그 한도의 버킷이 넘어가는 시각(UTC)까지 남은 초.
 * 예전엔 시간 한도만 3600, 나머지(주·월)는 86400 고정이라 주간 한도가 "약 1일 후 다시 시도" 로 안내됐다.
 * 조회(getUserQuotaStatus 의 resetAt)와 오류가 같은 식(quotaWindowResetAt)을 쓰는지도 고정한다.
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';

jest.mock('../../services/org/membership-cache', () => ({ budgetedOrgsFor: async () => [], clearOrgMembershipCache: () => undefined, activeOrgFor: async () => null, membershipsFor: async () => [] }));
// 사용자별 한도 덮어쓰기 행 없음 = 전역 한도(LLM_*_TOKEN_LIMIT). DB 를 열지 않는다(grants 조회는 fail-open 0).
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../data/repositories/user-quota-override-repository', () => ({
    UserQuotaOverrideRepository: jest.fn().mockImplementation(() => ({ getWithSettings: async () => ({ row: null, settings: {} }) })),
}));

import {
    reserveUserQuota, checkUserQuota, checkUserCostBudget, getUserQuotaStatus,
    quotaWindowResetAt, secondsUntilQuotaReset, costMonthKey,
} from '../user-quota';
import { QuotaExceededError } from '../../errors/quota-exceeded.error';
import { getKeyValueStore, resetKeyValueStoreForTests } from '../../storage';
import { resetConfig } from '../../config/env';
import { quotaExceededMessage } from '../../sockets/ws-chat-locales';

const HOUR_S = 3_600;
const DAY_S = 86_400;
const WEEK_MS = 7 * DAY_S * 1000;
/** 주 버킷은 epoch 기준 7일(목요일 00:00 UTC 시작) — 2026-12-03T00:00Z 가 한 주의 시작 */
const WEEK_START = Date.UTC(2026, 11, 3, 0, 0, 0);

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
    process.env.STORAGE_BACKEND = 'memory';
    process.env.LLM_HOURLY_TOKEN_LIMIT = '0'; // 0 = 무제한 — 시험마다 필요한 한도만 켠다
    process.env.LLM_WEEKLY_TOKEN_LIMIT = '0';
    delete process.env.USER_MONTHLY_COST_BUDGET_MICROS;
    delete process.env.QUOTA_FAIL_MODE;
    resetConfig(); resetKeyValueStoreForTests();
});
afterEach(() => { process.env = { ...ORIGINAL_ENV }; resetConfig(); resetKeyValueStoreForTests(); });

/** reject 된 QuotaExceededError 를 꺼낸다 */
async function caught(p: Promise<unknown>): Promise<QuotaExceededError> {
    try { await p; } catch (e) { if (e instanceof QuotaExceededError) return e; throw e; }
    throw new Error('QuotaExceededError 가 나지 않았다');
}

describe('quotaWindowResetAt · secondsUntilQuotaReset', () => {
    const now = Date.UTC(2026, 11, 5, 10, 20, 0); // 2026-12-05 10:20 UTC (토)

    it('시간·주·월 버킷이 넘어가는 시각(UTC)', () => {
        expect(new Date(quotaWindowResetAt('hourly', now)).toISOString()).toBe('2026-12-05T11:00:00.000Z');
        expect(new Date(quotaWindowResetAt('weekly', now)).toISOString()).toBe('2026-12-10T00:00:00.000Z');
        expect(new Date(quotaWindowResetAt('monthly', now)).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    });

    it('남은 초는 올림, 경계 바로 위에서도 다음 경계까지', () => {
        expect(secondsUntilQuotaReset('hourly', now)).toBe(40 * 60);
        expect(secondsUntilQuotaReset('hourly', Date.UTC(2026, 11, 5, 10, 59, 59) + 500)).toBe(1); // 경계 0.5초 전
        expect(secondsUntilQuotaReset('weekly', WEEK_START)).toBe(7 * DAY_S);
    });

    it('조회의 resetAt 과 같은 식 — 사용량 화면과 초과 안내가 같은 시각을 말한다', async () => {
        process.env.LLM_HOURLY_TOKEN_LIMIT = '1000'; process.env.LLM_WEEKLY_TOKEN_LIMIT = '5000'; resetConfig();
        const status = await getUserQuotaStatus('u1', now);
        expect(status?.hourly.resetAt).toBe(quotaWindowResetAt('hourly', now));
        expect(status?.weekly.resetAt).toBe(quotaWindowResetAt('weekly', now));
    });
});

describe('초과 오류의 retryAfterSeconds 는 그 한도의 버킷 경계까지', () => {
    it('주간 한도: 주 시작 1시간 뒤면 약 7일 — "약 1일" 이 아니다', async () => {
        process.env.LLM_WEEKLY_TOKEN_LIMIT = '1000'; resetConfig();
        const now = WEEK_START + HOUR_S * 1000;
        await reserveUserQuota('u1', 800, now);
        const err = await caught(reserveUserQuota('u1', 300, now));
        expect(err.quotaType).toBe('weekly');
        expect(err.retryAfterSeconds).toBe(7 * DAY_S - HOUR_S);
        expect(err.retryAfterSeconds).not.toBe(DAY_S);
        const ko = quotaExceededMessage('ko', err);
        expect(ko).toContain('약 7일 후');
        expect(ko).not.toContain('약 1일');
        expect(quotaExceededMessage('en', err)).toContain('in about 7 days');
    });

    it('주간 한도: 주 끝 2시간 전이면 약 2시간 (checkUserQuota 경로도 같다)', async () => {
        process.env.LLM_WEEKLY_TOKEN_LIMIT = '1000'; resetConfig();
        const now = WEEK_START + WEEK_MS - 2 * HOUR_S * 1000;
        await reserveUserQuota('u1', 1000, now);
        const err = await caught(checkUserQuota('u1', now));
        expect(err.quotaType).toBe('weekly');
        expect(err.retryAfterSeconds).toBe(2 * HOUR_S);
        expect(quotaExceededMessage('ko', err)).toContain('약 2시간 후');
    });

    it('시간 한도: 정시 45분 뒤면 15분', async () => {
        process.env.LLM_HOURLY_TOKEN_LIMIT = '1000'; resetConfig();
        const now = Date.UTC(2026, 11, 5, 9, 45, 0);
        await reserveUserQuota('u1', 900, now);
        const err = await caught(reserveUserQuota('u1', 200, now));
        expect(err.quotaType).toBe('hourly');
        expect(err.retryAfterSeconds).toBe(15 * 60);
        expect(quotaExceededMessage('ko', err)).toContain('약 15분 후');
    });

    it('월 비용 예산: 다음 달 1일 00:00 UTC 까지', async () => {
        process.env.USER_MONTHLY_COST_BUDGET_MICROS = '100'; resetConfig();
        const now = Date.UTC(2026, 11, 5, 0, 0, 0);
        await getKeyValueStore().set(costMonthKey('u1', now), 150, 60_000);
        const err = await caught(checkUserCostBudget('u1', now));
        expect(err.quotaType).toBe('cost_monthly');
        expect(err.retryAfterSeconds).toBe((Date.UTC(2027, 0, 1) - now) / 1000); // 27일
        expect(quotaExceededMessage('ko', err)).toContain('약 27일 후');
    });
});
