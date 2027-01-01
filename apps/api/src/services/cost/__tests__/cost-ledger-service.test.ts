/**
 * 단가 해석 우선순위 DB(정확) > DB(*) > 코드/env 폴백 > 0, 원장 행 계산.
 */
const listAll = jest.fn(async () => [] as Array<{ kind: string; rate_key: string; unit: string; usd_micros_per_unit: string }>);
const insert = jest.fn(async (_row: unknown) => undefined);
jest.mock('../../../data/repositories/cost-rate-repository', () => ({ CostRateRepository: jest.fn().mockImplementation(() => ({ listAll })) }));
jest.mock('../../../data/repositories/cost-ledger-repository', () => ({ CostLedgerRepository: jest.fn().mockImplementation(() => ({ insert })) }));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
// 청구 대상 조직(chargeOrgFor) = 활성 조직 o1(예산 없음)
jest.mock('../../org/membership-cache', () => ({
    activeOrgFor: async () => ({ orgId: 'o1', orgRole: 'member' }),
    budgetedOrgsFor: async () => [],
    membershipsFor: async () => [],
    clearOrgMembershipCache: () => undefined,
}));

import { resolveRateFromTable, fallbackRate, recordCostAsync, recordLlmCost, clearCostRateCache } from '../cost-ledger-service';
import { runWithCostSession } from '../../../utils/cost-attribution-context';
import { getKeyValueStore, resetKeyValueStoreForTests } from '../../../storage';
import { resetConfig } from '../../../config/env';
import { costMonthKey, orgCostMonthKey } from '../../../llm/user-quota';
import { LOCAL_LLM_COST } from '../../../config/cost-defaults';
import { ledgerOwnerOfTarget } from '../../../config/cost-kinds';

describe('ledgerOwnerOfTarget', () => {
    test('사용자 키 byok · 서버 공용 키 server · 로컬 user — 서버 공용 키 호출을 사용자 몫으로 적지 않는다', () => {
        expect(ledgerOwnerOfTarget('user')).toBe('byok');
        expect(ledgerOwnerOfTarget('server')).toBe('server');
        expect(ledgerOwnerOfTarget('local')).toBe('user');
    });
});

describe('resolveRateFromTable', () => {
    const table = new Map<string, number>([['llm.local|retired-chat-model|token_in', 0.5], ['llm.local|*|token_out', 1.5]]);
    test('정확 일치 → 와일드카드 → 폴백', () => {
        expect(resolveRateFromTable(table, 'llm.local', 'retired-chat-model', 'token_in')).toBe(0.5);
        expect(resolveRateFromTable(table, 'llm.local', 'other', 'token_out')).toBe(1.5);
        expect(resolveRateFromTable(table, 'llm.local', 'other', 'token_in')).toBe(fallbackRate('llm.local', 'other', 'token_in'));
    });
    test('외부 폴백은 external-pricing 상수표, 미등록은 0', () => {
        expect(fallbackRate('llm.external', 'openrouter:openai/gpt-5', 'token_in')).toBeGreaterThan(0);
        expect(fallbackRate('llm.external', 'nowhere:model', 'token_in')).toBe(0);
        expect(fallbackRate('media.image.generate', 'x', 'image')).toBe(0);
    });
});

describe('recordCostAsync', () => {
    // 루트 .env·셸이 STORAGE_BACKEND=redis 여도 실제 Redis 에 쓰지 않도록(연결이 남아 워커가 끝나지 않는다)
    // 그리고 메모리 저장소 회귀를 검증하도록 백엔드를 메모리로 고정한다.
    const originalBackend = process.env.STORAGE_BACKEND;
    beforeEach(() => {
        process.env.STORAGE_BACKEND = 'memory';
        resetConfig();
        resetKeyValueStoreForTests();
        clearCostRateCache(); listAll.mockReset(); insert.mockReset(); listAll.mockResolvedValue([]);
    });
    afterEach(() => {
        if (originalBackend === undefined) delete process.env.STORAGE_BACKEND;
        else process.env.STORAGE_BACKEND = originalBackend;
        resetConfig();
        resetKeyValueStoreForTests();
    });
    test.each([
        ['nowhere:model', undefined, undefined, 'unpriced'],
        ['nowhere:model', undefined, 0, 'direct'],
        ['nowhere:model', '*', undefined, 'db_wildcard'],
        ['nowhere:model', 'nowhere:model', undefined, 'db_exact'],
        ['openrouter:openai/gpt-5', undefined, undefined, 'catalog_model'],
        ['openrouter:example', undefined, undefined, 'catalog_provider'],
    ] as const)('외부 원장 단가 근거 %s %s %s → %s', async (rateKey, dbKey, directCostUsdMicros, rateSource) => {
        if (dbKey) listAll.mockResolvedValue([{ kind: 'llm.external', rate_key: dbKey, unit: 'token_in', usd_micros_per_unit: '0' }]);
        await recordCostAsync({ userId: 'u1', kind: 'llm.external', rateKey, unit: 'token_in', quantity: 2,
            directCostUsdMicros, costOwner: 'byok', meta: { promptTokens: 2 } });
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({ meta: { promptTokens: 2, rateSource } }));
        if (!rateSource.startsWith('catalog')) expect(insert).toHaveBeenCalledWith(expect.objectContaining({ costUsdMicros: 0 }));
    });

    // 운영 대조(2026-12-13): 사용자 HASA 키로 부른 재순위 임베딩 35건이 kind search.rerank·금액 0 으로만 남아 미등록인지 명시적 0 인지 알 수 없었다
    test.each([
        ['search.rerank', 'call', 'hasa/nemotron-embed-8b', undefined, 'unpriced'],
        ['search.embed', 'call', 'hasa/nemotron-embed-8b', 'hasa/nemotron-embed-8b', 'db_exact'],
        ['search.embed', 'call', 'hasa/nemotron-embed-8b', '*', 'db_wildcard'],
        ['media.image.generate', 'image', 'gemini:imagen', undefined, 'unpriced'],
    ] as const)('사용자 키(byok) 호출은 kind 와 무관하게 단가 근거를 남긴다 — %s/%s %s (DB %s) → %s', async (kind, unit, rateKey, dbKey, rateSource) => {
        if (dbKey) listAll.mockResolvedValue([{ kind, rate_key: dbKey, unit, usd_micros_per_unit: '0' }]);
        await recordCostAsync({ userId: 'u1', kind, rateKey, unit, quantity: 1, costOwner: 'byok', meta: { promptTokens: 9 } });
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({ costUsdMicros: 0, meta: { promptTokens: 9, rateSource } }));
    });
    test('onStored 는 행이 원장에 적힐 때마다 그 토큰으로 부르고, 적지 못한 행은 부르지 않는다', async () => {
        const onStored = jest.fn();
        const call = { userId: 'u1', model: 'm', external: false, promptTokens: 2, completionTokens: 3, costOwner: 'user' as const, onStored };
        const settled = () => new Promise((resolve) => { setImmediate(resolve); });
        let finish: (value: undefined) => void = () => undefined;
        insert.mockResolvedValueOnce(undefined).mockImplementationOnce(() => new Promise<undefined>((resolve) => { finish = resolve; }));
        await recordLlmCost(call);
        await settled();
        expect(insert).toHaveBeenCalledTimes(2);
        expect(onStored.mock.calls).toEqual([[2]]);
        finish(undefined);
        await settled();
        expect(onStored.mock.calls).toEqual([[2], [3]]);

        insert.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('db down'));
        await recordLlmCost(call);
        await settled();
        expect(onStored.mock.calls).toEqual([[2], [3], [2]]);
    });
    test('사용이 속한 시각을 주면 원장 행과 월 비용 버킷이 모두 그 시각의 기간에 든다', async () => {
        const occurredAt = new Date(Date.UTC(2026, 10, 30, 23, 59, 59));
        listAll.mockResolvedValue([{ kind: 'llm.local', rate_key: 'm', unit: 'token_in', usd_micros_per_unit: '7' }]);
        clearCostRateCache();
        await recordLlmCost({ userId: 'u1', model: 'm', external: false, promptTokens: 2, completionTokens: 3, costOwner: 'user', occurredAt });
        for (let i = 0; i < 5; i++) await new Promise((resolve) => { setImmediate(resolve); });
        expect(insert.mock.calls.map(([row]) => (row as { occurredAt: Date }).occurredAt)).toEqual([occurredAt, occurredAt]);
        expect(await getKeyValueStore().get(costMonthKey('u1', occurredAt.getTime()))).toBeGreaterThanOrEqual(14);
        expect(await getKeyValueStore().get(costMonthKey('u1', Date.now()))).toBeNull();
    });
    test('onStored 는 월 비용 버킷을 기다리지 않고, 원장에 들어가지 않은 중복에는 부르지 않는다', async () => {
        const onStored = jest.fn();
        const rates = new Map([['llm.local|m|token_in', 1]]);
        const incrBy = jest.spyOn(getKeyValueStore(), 'incrBy').mockImplementation(() => new Promise(() => undefined));
        try {
            const entry = { userId: 'u1', kind: 'llm.local', rateKey: 'm', unit: 'token_in', quantity: 200, costOwner: 'user' } as const;
            void recordCostAsync(entry, Date.now(), rates, onStored);
            await new Promise((resolve) => { setImmediate(resolve); });
            expect(incrBy).toHaveBeenCalledTimes(1);
            expect(onStored.mock.calls).toEqual([[entry]]);
            insert.mockResolvedValueOnce(false as never);
            await recordCostAsync(entry, Date.now(), rates, onStored);
            expect(onStored).toHaveBeenCalledTimes(1);
        } finally { incrBy.mockRestore(); }
    });
    test('외부 모델은 서버 키여도 근거를 남긴다(종전과 같다)', async () => {
        await recordCostAsync({ userId: 'u1', kind: 'llm.external', rateKey: 'nowhere:model', unit: 'token_in', quantity: 1, costOwner: 'server' });
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({ meta: { rateSource: 'unpriced' } }));
    });
    test.each([
        ['llm.local', 'token_in', 'user'],
        ['search.embed', 'call', 'server'],
        ['tool.web_search', 'call', 'server'],
    ] as const)('사용자 키도 외부 모델도 아닌 행은 meta 를 바꾸지 않는다 — %s/%s %s', async (kind, unit, costOwner) => {
        await recordCostAsync({ userId: 'u1', kind, rateKey: 'k', unit, quantity: 1, costOwner });
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({ meta: undefined }));
    });
    test('코드·env 폴백이 0 보다 크면 config, 0 이면 unpriced — 0 을 무료로 적지 않는다', async () => {
        const local = LOCAL_LLM_COST as { INPUT_USD_PER_1M: number };
        const before = local.INPUT_USD_PER_1M;
        try {
            local.INPUT_USD_PER_1M = 3;
            await recordCostAsync({ userId: 'u1', kind: 'llm.local', rateKey: 'm', unit: 'token_in', quantity: 2, costOwner: 'byok' });
            expect(insert).toHaveBeenLastCalledWith(expect.objectContaining({ costUsdMicros: 6, meta: { rateSource: 'config' } }));
            local.INPUT_USD_PER_1M = 0;
            await recordCostAsync({ userId: 'u1', kind: 'llm.local', rateKey: 'm', unit: 'token_in', quantity: 2, costOwner: 'byok' });
            expect(insert).toHaveBeenLastCalledWith(expect.objectContaining({ costUsdMicros: 0, meta: { rateSource: 'unpriced' } }));
        } finally { local.INPUT_USD_PER_1M = before; }
    });

    test('DB 단가 × 수량 을 반올림해 적재하고 활성 조직을 귀속', async () => {
        listAll.mockResolvedValue([{ kind: 'llm.local', rate_key: '*', unit: 'token_in', usd_micros_per_unit: '2' }]);
        await recordCostAsync({ userId: 'u1', kind: 'llm.local', rateKey: 'm', unit: 'token_in', quantity: 1001, costOwner: 'user' });
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', orgId: 'o1', costUsdMicros: 2002, usdMicrosPerUnit: 2 }));
    });
    test('확정 비용이 있으면 단가 계산을 건너뛴다', async () => {
        await recordCostAsync({ userId: 'u1', kind: 'llm.external', rateKey: 'openrouter:x', unit: 'token_out', quantity: 10, costOwner: 'byok', directCostUsdMicros: 777 });
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({ costUsdMicros: 777 }));
        expect(listAll).not.toHaveBeenCalled();
    });
    test('수량 0·게스트 처리', async () => {
        await recordCostAsync({ userId: 'guest', kind: 'llm.local', rateKey: 'm', unit: 'token_in', quantity: 0, costOwner: 'user' });
        expect(insert).not.toHaveBeenCalled();
        await recordCostAsync({ userId: 'guest', kind: 'llm.local', rateKey: 'm', unit: 'token_in', quantity: 5, costOwner: 'user' });
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({ userId: null, orgId: null }));
    });
    test('비용 귀속 문맥 안에서 적재하면 그 세션 id 가 붙는다 — 외부 모델 사용분처럼 호출부가 세션을 모르는 경로', async () => {
        await runWithCostSession('task-1', () => recordCostAsync({ userId: 'u1', kind: 'llm.external', rateKey: 'openrouter:x', unit: 'token_out', quantity: 10, costOwner: 'byok', ctx: { feature: 'role:agent' } }));
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'task-1', feature: 'role:agent' }));
    });
    test('호출부가 준 세션 id 가 문맥보다 우선하고, 문맥 밖이면 null', async () => {
        await runWithCostSession('task-1', () => recordCostAsync({ userId: 'u1', kind: 'llm.local', rateKey: 'm', unit: 'token_in', quantity: 5, costOwner: 'user', ctx: { sessionId: 'explicit' } }));
        expect(insert).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'explicit' }));
        await recordCostAsync({ userId: 'u1', kind: 'llm.local', rateKey: 'm', unit: 'token_in', quantity: 5, costOwner: 'user' });
        expect(insert).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: null }));
    });

    test('메모리 저장소에서도 월 비용 버킷이 기록 직후 사라지지 않는다(62일 TTL 이 1ms 로 줄던 문제)', async () => {
        const now = Date.now();
        const store = getKeyValueStore();
        expect(store.backend).toBe('memory');
        const k = costMonthKey('u-bucket', now);
        await recordCostAsync({ userId: 'u-bucket', kind: 'llm.external', rateKey: 'openrouter:x', unit: 'token_out', quantity: 10, costOwner: 'byok', directCostUsdMicros: 500 }, now);
        await new Promise((r) => setTimeout(r, 20));
        expect(await store.get(k)).toBe(500);
        // 청구 대상 조직의 월 비용 버킷에도 같은 값이 쌓인다
        expect(await store.get(orgCostMonthKey('o1', now))).toBe(500);
    });

    test('멱등 키 충돌로 원장에 안 들어간 중복은 월 비용 버킷에도 더하지 않는다', async () => {
        const now = Date.now();
        const store = getKeyValueStore();
        const k = costMonthKey('u-dup', now);
        insert.mockResolvedValueOnce(true as never).mockResolvedValueOnce(false as never);
        const entry = { userId: 'u-dup', kind: 'llm.external' as const, rateKey: 'openrouter:x', unit: 'token_out' as const, quantity: 10, costOwner: 'byok' as const, directCostUsdMicros: 300, idempotencyKey: 'dup-1' };
        await recordCostAsync(entry, now);
        await recordCostAsync(entry, now);
        expect(await store.get(k)).toBe(300);
    });
});
