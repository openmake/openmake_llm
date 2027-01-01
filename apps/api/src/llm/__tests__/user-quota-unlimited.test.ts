/** 사용자 토큰 한도는 기본으로 없다 — 0 이면 세기만 하고, 관리자가 값을 주면 다음 호출부터 그 값에서 거절한다. */
jest.mock('../../services/org/membership-cache', () => ({ budgetedOrgsFor: async () => [], clearOrgMembershipCache: () => undefined, activeOrgFor: async () => null, membershipsFor: async () => [] }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
/** 저장된 전역 설정(system_settings) */
let stored: Record<string, string> = {};
jest.mock('../../data/repositories/user-quota-override-repository', () => ({
    UserQuotaOverrideRepository: jest.fn().mockImplementation(() => ({ getWithSettings: async () => ({ row: null, settings: stored }) })),
}));
jest.mock('../../services/cost/quota-grants', () => ({
    grantsFor: async () => 0, maybeCreateRollover: async () => undefined, ensureOverageRequest: async () => undefined, subjectGrantsFor: async () => 0,
}));

import { assertUserQuotaAvailable, checkUserQuota, getUserQuotaStatus, reserveUserQuota, settleUserQuota } from '../user-quota';
import { getApiUsageTracker } from '../usage-tracker';
import { QuotaExceededError } from '../../errors/quota-exceeded.error';
import { applySettingsOverlay, getConfig, resetConfig } from '../../config/env';
import { SETTING_DEFS_BY_KEY } from '../../config/system-settings-registry';
import { resetKeyValueStoreForTests } from '../../storage';

const NOW = Date.UTC(2027, 0, 2, 10, 20, 0);
const HUGE = 50_000_000;
const ORIGINAL_ENV = { ...process.env };

/** 답 하나를 받아 쓴 만큼 정산한다 */
const spend = async (tokens: number) => { await settleUserQuota(await reserveUserQuota('11', tokens, NOW), tokens); };

beforeEach(() => {
    process.env.STORAGE_BACKEND = 'memory';
    // 빈 값은 적지 않은 것과 같다(기본값)
    process.env.LLM_HOURLY_TOKEN_LIMIT = '';
    process.env.LLM_WEEKLY_TOKEN_LIMIT = '';
    stored = {};
    applySettingsOverlay({});
    resetKeyValueStoreForTests();
    getApiUsageTracker().reset();
});
afterEach(() => { process.env = { ...ORIGINAL_ENV }; applySettingsOverlay({}); resetConfig(); resetKeyValueStoreForTests(); getApiUsageTracker().reset(); });

describe('사용자 토큰 한도 — 기본은 한도 없음', () => {
    it.each([['적지 않음', ''], ['0', '0']])('%s: 아무리 써도 거절하지 않고, 쓴 양은 센다', async (_name, value) => {
        process.env.LLM_HOURLY_TOKEN_LIMIT = value;
        process.env.LLM_WEEKLY_TOKEN_LIMIT = value;
        resetConfig();
        expect(getConfig()).toMatchObject({ llmHourlyTokenLimit: 0, llmWeeklyTokenLimit: 0 });

        for (let i = 0; i < 5; i++) await spend(HUGE);
        await expect(assertUserQuotaAvailable('11', NOW)).resolves.toBeUndefined();
        await expect(checkUserQuota('11', NOW)).resolves.toBeUndefined();
        const status = await getUserQuotaStatus('11', NOW);
        expect(status).toMatchObject({
            hourly: { used: 5 * HUGE, limit: 0, remaining: null },
            weekly: { used: 5 * HUGE, limit: 0, remaining: null },
        });
    });

    it('서버 전체 집계도 한도가 없으면 남은 양을 적지 않는다', () => {
        getApiUsageTracker().record(1234);
        expect(getApiUsageTracker().getQuotaStatus()).toEqual({
            hourly: { used: 1234, limit: 0, remaining: null },
            weekly: { used: 1234, limit: 0, remaining: null },
        });
    });

    it.each([['LLM_HOURLY_TOKEN_LIMIT', 'hourly'], ['LLM_WEEKLY_TOKEN_LIMIT', 'weekly']] as const)('실행 중에 %s 를 주면 다음 호출부터 그 값에서 거절하고, 0 으로 되돌리면 다시 받는다', async (key, type) => {
        const def = SETTING_DEFS_BY_KEY.get(key);
        expect(def).toMatchObject({ requiresRestart: false });
        expect(def!.validate.safeParse('0').success).toBe(true);

        await spend(900);
        stored = { [key]: '1000' };
        await spend(100); // 한도까지는 받는다
        expect((await getUserQuotaStatus('11', NOW))?.[type]).toMatchObject({ used: 1000, limit: 1000, remaining: 0 });
        const refused = await reserveUserQuota('11', 1, NOW).catch((e: unknown) => e);
        expect(refused).toBeInstanceOf(QuotaExceededError);
        expect(refused).toMatchObject({ quotaType: type });

        stored = { [key]: '0' };
        await expect(spend(HUGE)).resolves.toBeUndefined();
    });
});
