/** 쿼터 정산 잡 — 버킷을 "원장 합계 + 진행 중인 예약"에 맞추고, 재는 동안 움직인 몫을 지우지 않는다. */
jest.mock('../../org/membership-cache', () => ({
    budgetedOrgsFor: async () => [], clearOrgMembershipCache: () => undefined, activeOrgFor: async () => null, membershipsFor: async () => [],
}));
jest.mock('../../../data/repositories/user-quota-override-repository', () => ({
    UserQuotaOverrideRepository: jest.fn().mockImplementation(() => ({ get: async () => null })),
}));
/** 원장의 사용자별 합계와, 원장을 읽을 때마다 부르는 것 */
const ledger = new Map<string, number>();
let onLedgerRead: (nth: number) => Promise<void> = async () => undefined;
let reads = 0;
jest.mock('../../../data/models/unified-database', () => ({
    getPool: () => ({
        query: async (sql: string) => {
            if (!sql.includes('GROUP BY user_id')) return { rows: [] };
            const rows = [...ledger].map(([user_id, tokens]) => ({ user_id, tokens: String(tokens) }));
            await onLedgerRead(++reads);
            return { rows };
        },
    }),
}));

import { reconcileQuotaBuckets } from '../quota-reconcile-job';
import { monthBucketKey, recordUserUsage, reserveUserQuota, settleUserQuota, weekBucketKey } from '../../../llm/user-quota';
import { getKeyValueStore, resetKeyValueStoreForTests } from '../../../storage';
import { resetConfig } from '../../../config/env';

const NOW = Date.UTC(2026, 11, 9, 10, 20, 0);
const HOUR = 3_600_000;
const buckets = async (now = NOW) => Promise.all([weekBucketKey('u1', now), monthBucketKey('u1', now)].map(async (k) => (await getKeyValueStore().get<number>(k)) ?? 0));
/** 끝난 호출 하나 — 버킷과 원장에 함께 남는다 */
const used = async (tokens: number) => { await recordUserUsage('u1', tokens, NOW); ledger.set('u1', (ledger.get('u1') ?? 0) + tokens); };

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
    process.env.STORAGE_BACKEND = 'memory';
    resetConfig(); resetKeyValueStoreForTests();
    ledger.clear(); reads = 0; onLedgerRead = async () => undefined;
});
afterEach(() => { process.env = { ...ORIGINAL_ENV }; resetConfig(); resetKeyValueStoreForTests(); });

test.each([['쓴 만큼', 200, 300], ['취소', 0, 100]])('답을 기다리는 예약은 남기고, 그 호출이 끝나면(%s) 원장과 같아진다', async (_name, actual, expected) => {
    await used(100);
    const waiting = await reserveUserQuota('u1', 1000, NOW);
    expect(await reconcileQuotaBuckets(NOW, 0)).toBe(0);
    expect(await buckets()).toEqual([1100, 1100]);
    await settleUserQuota(waiting, actual);
    expect(await buckets()).toEqual([expected, expected]);
});

test('끝내지 못하고 죽은 호출의 예약은 시간이 지나면 되돌리고, 지금 기다리는 예약은 남긴다', async () => {
    await used(100);
    await reserveUserQuota('u1', 1000, NOW);
    const later = NOW + 4 * HOUR;
    const waiting = await reserveUserQuota('u1', 50, later);
    expect(await reconcileQuotaBuckets(later, 0)).toBe(2);
    expect(await buckets(later)).toEqual([150, 150]);
    await settleUserQuota(waiting, 50);
    expect(await buckets(later)).toEqual([150, 150]);
});

test('재는 동안 끝난 호출의 몫을 지우지 않고 다시 재서 맞춘다', async () => {
    await used(100);
    await getKeyValueStore().incrBy(weekBucketKey('u1', NOW), 40);
    onLedgerRead = async (nth) => { if (nth === 2) await used(30); };
    await reconcileQuotaBuckets(NOW, 0);
    expect(await buckets()).toEqual([130, 130]);
});

test('비어 있는 버킷은 원장으로 채우고, 원장이 없는 사용자는 건드리지 않는다', async () => {
    ledger.set('u1', 70);
    await recordUserUsage('u2', 9, NOW);
    expect(await reconcileQuotaBuckets(NOW, 0)).toBe(2);
    expect(await buckets()).toEqual([70, 70]);
    expect(await getKeyValueStore().get(weekBucketKey('u2', NOW))).toBe(9);
});

test('두 프로세스가 한꺼번에 돌아도 차이는 한 번만 더하고, 다음 회차는 다시 돈다', async () => {
    await used(100);
    await getKeyValueStore().incrBy(weekBucketKey('u1', NOW), 40);
    const done = await Promise.all([reconcileQuotaBuckets(NOW, 0), reconcileQuotaBuckets(NOW, 0)]);
    expect(done.sort()).toEqual([0, 1]);
    expect(await buckets()).toEqual([100, 100]);
    await getKeyValueStore().incrBy(weekBucketKey('u1', NOW), 40);
    expect(await reconcileQuotaBuckets(NOW, 0)).toBe(1);
});
