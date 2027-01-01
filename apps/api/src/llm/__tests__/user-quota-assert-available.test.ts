/**
 * assertUserQuotaAvailable — 응답 시작 전 "이미 소진된 한도" 검사. 예약(reserveUserQuota)과 같은 판정이지만 버킷을 올리지 않는다.
 * OpenAI 호환 스트리밍이 헤더 전에 429 를 내려고 쓰고, 실제 예약은 LLMClient 가 한 번 한다(두 번 예약하지 않는다).
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';

jest.mock('../../services/org/membership-cache', () => ({ budgetedOrgsFor: async () => [], clearOrgMembershipCache: () => undefined, activeOrgFor: async () => null, membershipsFor: async () => [] }));
// 사용자별 한도 덮어쓰기 행 없음 = 전역 한도(LLM_*_TOKEN_LIMIT). DB 를 열지 않는다.
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../data/repositories/user-quota-override-repository', () => ({
    UserQuotaOverrideRepository: jest.fn().mockImplementation(() => ({ getWithSettings: async () => ({ row: null, settings: {} }) })),
}));
const mockGrantsFor = jest.fn(async (..._a: unknown[]) => 0);
jest.mock('../../services/cost/quota-grants', () => ({
    grantsFor: (...a: unknown[]) => mockGrantsFor(...a),
    maybeCreateRollover: async () => undefined,
    ensureOverageRequest: async () => undefined,
    subjectGrantsFor: async () => 0,
}));

import { assertUserQuotaAvailable, checkUserQuota, getUserQuotaStatus, reserveUserQuota } from '../user-quota';
import { QuotaExceededError } from '../../errors/quota-exceeded.error';
import { QuotaUnavailableError } from '../../errors/quota-unavailable.error';
import { getKeyValueStore, resetKeyValueStoreForTests } from '../../storage';
import { resetConfig } from '../../config/env';

const NOW = Date.UTC(2026, 11, 5, 10, 20, 0);
const hourKey = (u: string) => `llmq:${u}:h:${Math.floor(NOW / 3_600_000)}`;

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
    process.env.STORAGE_BACKEND = 'memory';
    process.env.LLM_HOURLY_TOKEN_LIMIT = '1000';
    process.env.LLM_WEEKLY_TOKEN_LIMIT = '0';
    delete process.env.QUOTA_FAIL_MODE;
    resetConfig(); resetKeyValueStoreForTests();
    mockGrantsFor.mockReset(); mockGrantsFor.mockResolvedValue(0);
});
afterEach(() => { process.env = { ...ORIGINAL_ENV }; resetConfig(); resetKeyValueStoreForTests(); });

describe('assertUserQuotaAvailable', () => {
    it('한도가 남아 있으면 통과하고 버킷을 올리지 않는다', async () => {
        await reserveUserQuota('u1', 400, NOW);
        await expect(assertUserQuotaAvailable('u1', NOW)).resolves.toBeUndefined();
        expect(await getKeyValueStore().get<number>(hourKey('u1'))).toBe(400);
    });

    it('이미 소진됐으면 예약과 같은 QuotaExceededError(종류·사용량·Retry-After)', async () => {
        await reserveUserQuota('u1', 1000, NOW);
        await expect(assertUserQuotaAvailable('u1', NOW)).rejects.toMatchObject({
            quotaType: 'hourly', used: 1000, limit: 1000, retryAfterSeconds: 40 * 60,
        });
        expect(await getKeyValueStore().get<number>(hourKey('u1'))).toBe(1000);
    });

    it('누적치만 본다 — 이번 요청분까지 더해 넘는 경우는 실제 예약에서 걸린다', async () => {
        await reserveUserQuota('u1', 900, NOW);
        await expect(assertUserQuotaAvailable('u1', NOW)).resolves.toBeUndefined();
        await expect(reserveUserQuota('u1', 200, NOW)).rejects.toBeInstanceOf(QuotaExceededError);
    });

    it('승인된 추가분까지를 한도로 본다 — 사전 검사(checkUserQuota)와 잔여 조회도 같다', async () => {
        await getKeyValueStore().set(hourKey('u1'), 1200, 60_000);
        mockGrantsFor.mockResolvedValue(500); // 유효 한도 1500
        await expect(assertUserQuotaAvailable('u1', NOW)).resolves.toBeUndefined();
        await expect(checkUserQuota('u1', NOW)).resolves.toBeUndefined();
        // 주간은 한도가 없다 — 추가분이 있어도 한도가 생기지 않는다
        expect(await getUserQuotaStatus('u1', NOW)).toMatchObject({ hourly: { used: 1200, limit: 1500, granted: 500, remaining: 300 }, weekly: { limit: 0, remaining: null } });
        await getKeyValueStore().set(hourKey('u1'), 1500, 60_000);
        await expect(checkUserQuota('u1', NOW)).rejects.toMatchObject({ quotaType: 'hourly', used: 1500, limit: 1500 });
    });

    it('저장소 장애: closed 면 QuotaUnavailableError, open 이면 통과', async () => {
        const spy = jest.spyOn(getKeyValueStore(), 'get').mockRejectedValue(new Error('kv down'));
        process.env.QUOTA_FAIL_MODE = 'closed'; resetConfig();
        await expect(assertUserQuotaAvailable('u1', NOW)).rejects.toBeInstanceOf(QuotaUnavailableError);
        process.env.QUOTA_FAIL_MODE = 'open'; resetConfig();
        await expect(assertUserQuotaAvailable('u1', NOW)).resolves.toBeUndefined();
        spy.mockRestore();
    });

    it('비인증은 검사하지 않는다', async () => {
        await expect(assertUserQuotaAvailable('guest', NOW)).resolves.toBeUndefined();
        await expect(assertUserQuotaAvailable(undefined, NOW)).resolves.toBeUndefined();
    });
});
