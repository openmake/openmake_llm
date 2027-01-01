/** 쿼터 정산 잡 — 버킷을 "원장 합계 + 진행 중인 예약"에 맞추고, 재는 동안 움직인 몫을 지우지 않는다. */
/** u1 의 토큰이 청구되는 조직(없으면 개인) */
let org: string | null = null;
jest.mock('../../org/membership-cache', () => ({
    budgetedOrgsFor: async () => (org ? [{ orgId: org, budget: 1_000_000, costBudgetMicros: 0 }] : []),
    clearOrgMembershipCache: () => undefined, activeOrgFor: async () => (org ? { orgId: org } : null), membershipsFor: async () => (org ? [{ orgId: org }] : []),
}));
jest.mock('../../../data/repositories/user-quota-override-repository', () => ({
    UserQuotaOverrideRepository: jest.fn().mockImplementation(() => ({ get: async () => null })),
}));
/** 원장의 사용자별 합계와, 원장을 읽을 때마다 부르는 것 */
const ledger = new Map<string, number>();
const orgLedger = new Map<string, number>();
let onLedgerRead: (nth: number) => Promise<void> = async () => undefined;
let reads = 0;
jest.mock('../../../data/models/unified-database', () => ({
    getPool: () => ({
        query: async (sql: string) => {
            if (sql.includes('GROUP BY org_id')) return { rows: [...orgLedger].map(([org_id, tokens]) => ({ org_id, tokens: String(tokens) })) };
            if (!sql.includes('GROUP BY user_id')) return { rows: [] };
            const rows = [...ledger].map(([user_id, tokens]) => ({ user_id, tokens: String(tokens) }));
            await onLedgerRead(++reads);
            return { rows };
        },
    }),
}));

import { reconcileQuotaBuckets } from '../quota-reconcile-job';
import { clearOrgBudgetCache, monthBucketKey, orgMonthKey, recordUserUsage, reserveUserQuota, settleUserQuota, weekBucketKey, type ReleaseStored } from '../../../llm/user-quota';
import { getKeyValueStore, resetKeyValueStoreForTests } from '../../../storage';
import { resetConfig } from '../../../config/env';

const NOW = Date.UTC(2026, 11, 9, 10, 20, 0);
const HOUR = 3_600_000;
const at = (now: number) => () => now;
const buckets = async (now = NOW) => Promise.all([weekBucketKey('u1', now), monthBucketKey('u1', now)].map(async (k) => (await getKeyValueStore().get<number>(k)) ?? 0));
/** 원장에 한 행이 적힌다 — 그 호출의 몫을 내리는 것까지 기다린다 */
const writeRow = async (release: ReleaseStored, tokens: number) => {
    ledger.set('u1', (ledger.get('u1') ?? 0) + tokens);
    release(tokens);
    await new Promise(setImmediate);
};
/** 끝난 호출 하나 — 버킷과 원장에 함께 남는다 */
const used = async (tokens: number, now = NOW) => { await writeRow(await recordUserUsage('u1', tokens, now), tokens); };

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
    process.env.STORAGE_BACKEND = 'memory';
    resetConfig(); resetKeyValueStoreForTests();
    ledger.clear(); orgLedger.clear(); org = null; reads = 0; onLedgerRead = async () => undefined;
});
afterEach(() => { process.env = { ...ORIGINAL_ENV }; resetConfig(); resetKeyValueStoreForTests(); });

test.each([['쓴 만큼', 200, 300], ['취소', 0, 100]])('답을 기다리는 예약은 남기고, 그 호출이 끝나면(%s) 원장과 같아진다', async (_name, actual, expected) => {
    await used(100);
    const waiting = await reserveUserQuota('u1', 1000, NOW);
    expect(await reconcileQuotaBuckets(at(NOW))).toBe(0);
    expect(await buckets()).toEqual([1100, 1100]);
    await settleUserQuota(waiting, actual);
    expect(await buckets()).toEqual([expected, expected]);
});

test('끝내지 못하고 죽은 호출의 예약은 시간이 지나면 되돌리고, 지금 기다리는 예약은 남긴다', async () => {
    await used(100);
    await reserveUserQuota('u1', 1000, NOW);
    const later = NOW + 4 * HOUR;
    const waiting = await reserveUserQuota('u1', 50, later);
    expect(await reconcileQuotaBuckets(at(later))).toBe(2);
    expect(await buckets(later)).toEqual([150, 150]);
    await settleUserQuota(waiting, 50);
    expect(await buckets(later)).toEqual([150, 150]);
});

test('재는 동안 끝난 호출의 몫을 지우지 않고 다시 재서 맞춘다', async () => {
    await used(100);
    await getKeyValueStore().incrBy(weekBucketKey('u1', NOW), 40);
    onLedgerRead = async (nth) => { if (nth === 2) await used(30); };
    await reconcileQuotaBuckets(at(NOW));
    expect(await buckets()).toEqual([130, 130]);
});

test('비어 있는 버킷은 원장으로 채우고, 원장이 없는 사용자는 건드리지 않는다', async () => {
    ledger.set('u1', 70);
    await recordUserUsage('u2', 9, NOW);
    expect(await reconcileQuotaBuckets(at(NOW))).toBe(2);
    expect(await buckets()).toEqual([70, 70]);
    expect(await getKeyValueStore().get(weekBucketKey('u2', NOW))).toBe(9);
});

test('두 프로세스가 한꺼번에 돌아도 차이는 한 번만 더하고, 다음 회차는 다시 돈다', async () => {
    await used(100);
    await getKeyValueStore().incrBy(weekBucketKey('u1', NOW), 40);
    const done = await Promise.all([reconcileQuotaBuckets(at(NOW)), reconcileQuotaBuckets(at(NOW))]);
    expect(done.sort()).toEqual([0, 1]);
    expect(await buckets()).toEqual([100, 100]);
    await getKeyValueStore().incrBy(weekBucketKey('u1', NOW), 40);
    expect(await reconcileQuotaBuckets(at(NOW))).toBe(1);
});

test('도는 사이 새 시간 칸에 올린 예약을 지우지 않는다', async () => {
    let now = Date.UTC(2026, 11, 9, 11, 59, 59); // 2시간 칸의 끝
    await used(100, now);
    await getKeyValueStore().incrBy(weekBucketKey('u1', now), 40);
    onLedgerRead = async (nth) => {
        if (nth !== 1) return;
        now += 2_000;
        await reserveUserQuota('u1', 1000, now);
    };
    await reconcileQuotaBuckets(() => now);
    expect(await buckets(now)).toEqual([1100, 1100]);
});

/** 쓴 만큼으로 정산한 호출 하나 — 원장에는 아직 없다 */
const settled = async (reserved: boolean, tokens = 300) => reserved
    ? settleUserQuota(await reserveUserQuota('u1', 1000, NOW), tokens)
    : recordUserUsage('u1', tokens, NOW);
const CALLS = [['예약한 호출', true], ['예약 없이 통과한 호출', false]] as const;

test.each(CALLS)('끝난 호출의 행이 하나씩 적히는 동안 언제 정산해도 쓴 만큼 그대로다 — %s', async (_name, reserved) => {
    await used(100);
    const release = await settled(reserved);
    for (const row of [0, 200, 100]) {
        await writeRow(release, row);
        expect(await reconcileQuotaBuckets(at(NOW))).toBe(0);
        expect(await buckets()).toEqual([400, 400]);
    }
});

test.each(CALLS)('원장에 적혔는데 그 몫을 내리지 못해도 두 번 세지 않고, 시간이 지난 뒤에도 그대로다 — %s', async (_name, reserved) => {
    await used(100);
    const release = await settled(reserved);
    ledger.set('u1', 300); // 한 행만 적힘, 내리기는 아직
    expect(await reconcileQuotaBuckets(at(NOW))).toBe(0);
    const incrByMany = jest.spyOn(getKeyValueStore(), 'incrByMany').mockRejectedValueOnce(new Error('연결 끊김'));
    release(200);
    await new Promise(setImmediate);
    expect(incrByMany).toHaveBeenCalledTimes(1);
    incrByMany.mockRestore();
    await writeRow(release, 100);
    for (const now of [NOW, NOW + 4 * HOUR]) {
        expect(await reconcileQuotaBuckets(at(now))).toBe(0);
        expect(await buckets()).toEqual([400, 400]);
    }
});

test.each([
    ['더 씀, 안 닿음', 500, false], ['더 씀, 닿고 응답만 잃음', 500, true], ['덜 씀, 안 닿음', 50, false], ['덜 씀, 닿고 응답만 잃음', 50, true],
])('정산이 실패해도(%s) 다른 호출의 예약을 지우지 않고, 시간이 지나면 원장과 같아진다', async (_name, actual, applied) => {
    await used(100);
    const failing = await reserveUserQuota('u1', 200, NOW);
    const store = getKeyValueStore();
    const real = store.incrByMany.bind(store);
    const incrByMany = jest.spyOn(store, 'incrByMany').mockImplementationOnce(async (items) => {
        if (applied) await real(items);
        throw new Error('연결 끊김');
    });
    const release = await settleUserQuota(failing, actual);
    incrByMany.mockRestore();
    // 원장에는 입력·출력 두 행으로 적힌다
    await writeRow(release, actual - 20);
    await writeRow(release, 20);
    const stored = 100 + actual;
    await reconcileQuotaBuckets(at(NOW));
    const waiting = await reserveUserQuota('u1', 400, NOW);
    await reconcileQuotaBuckets(at(NOW));
    for (const bucket of await buckets()) expect(bucket).toBeGreaterThanOrEqual(stored + 400);
    await settleUserQuota(waiting, 0);
    for (const bucket of await buckets()) expect(bucket).toBeGreaterThanOrEqual(stored);
    await reconcileQuotaBuckets(at(NOW + 6 * HOUR));
    expect(await buckets()).toEqual([stored, stored]);
});

test('끝내 적지 못한 몫은 시간이 지나면 원장에 맞춘다', async () => {
    await used(100);
    const release = await settled(true);
    await writeRow(release, 200);
    expect(await reconcileQuotaBuckets(at(NOW))).toBe(0);
    expect(await buckets()).toEqual([400, 400]);
    const later = NOW + 4 * HOUR;
    expect(await reconcileQuotaBuckets(at(later))).toBe(2);
    expect(await buckets(later)).toEqual([300, 300]);
});

test('진행 중인 호출이 있을 때 버킷을 잃으면 원장까지만 올리고, 그 호출이 끝난 뒤 마저 맞춘다', async () => {
    await used(100);
    const waiting = await reserveUserQuota('u1', 50, NOW);
    for (const key of [weekBucketKey('u1', NOW), monthBucketKey('u1', NOW)]) await getKeyValueStore().set(key, 0, HOUR);
    expect(await reconcileQuotaBuckets(at(NOW))).toBe(2);
    expect(await buckets()).toEqual([100, 100]);
    await writeRow(await settleUserQuota(waiting, 30), 30);
    expect(await reconcileQuotaBuckets(at(NOW))).toBe(2);
    expect(await buckets()).toEqual([130, 130]);
});

test('조직의 월 버킷도 원장과 아직 원장에 없는 몫 사이에 둔다', async () => {
    org = 'o1'; clearOrgBudgetCache();
    const waiting = await reserveUserQuota('u1', 1000, NOW);
    const key = orgMonthKey('o1', NOW);
    orgLedger.set('o1', 70);
    await getKeyValueStore().incrBy(key, 90); // 원장보다 20 많다
    expect(await reconcileQuotaBuckets(at(NOW))).toBe(1);
    expect(await getKeyValueStore().get(key)).toBe(1070);
    const release = await settleUserQuota(waiting, 300);
    orgLedger.set('o1', 270);
    for (const step of [() => undefined, () => release(200)]) {
        step();
        await new Promise(setImmediate);
        expect(await reconcileQuotaBuckets(at(NOW))).toBe(0);
        expect(await getKeyValueStore().get(key)).toBe(370);
    }
});
