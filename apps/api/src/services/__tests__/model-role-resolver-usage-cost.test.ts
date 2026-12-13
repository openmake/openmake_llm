/**
 * 역할(Planner·에이전트·심판 등) 경로의 사용량 기록 — LLMClient onUsage 1회 = 원장 이벤트 1건 + 사용량 표 1행.
 * 종전: 사용량 표 금액을 넘기지 않아 늘 0 이었고, 공급자 확정 비용(usage.cost)은 훅에 실리지 않아 버려졌다(2026-12-13 보고서 4절 D).
 * 지금: 사용량 표 금액 = 원장이 매긴 금액(DB → 상수표 → 0, 확정 비용 우선). 서버 공용 키는 사용량 표에 금액 열이 없어 원장만.
 */
type Row = { unit: string; quantity: number; costUsdMicros: number; costOwner: string; feature: string | null; idempotencyKey: string | null; meta?: Record<string, unknown> };
const listAll = jest.fn(async () => [] as Array<{ kind: string; rate_key: string; unit: string; usd_micros_per_unit: string }>);
const inserted: Row[] = [];
jest.mock('../../data/repositories/cost-rate-repository', () => ({ CostRateRepository: jest.fn().mockImplementation(() => ({ listAll })) }));
jest.mock('../../data/repositories/cost-ledger-repository', () => ({ CostLedgerRepository: jest.fn().mockImplementation(() => ({ insert: async (r: Row) => { inserted.push(r); return true; } })) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../org/membership-cache', () => ({
    activeOrgFor: async () => null, budgetedOrgsFor: async () => [], membershipsFor: async () => [], clearOrgMembershipCache: () => undefined,
}));
const serverKeyUsage: Array<[string, number]> = [];
jest.mock('../server-key-quota', () => ({
    checkServerKeyBudget: async () => null,
    recordServerKeyUsage: async (p: string, t: number) => { serverKeyUsage.push([p, t]); },
}));
const mockConfig = { llmGatewayProviders: [] as string[], llmRoleGatewayProviders: [] as string[], llmBaseUrl: 'http://127.0.0.1:13401', llmApiKey: 'test-master', llmDefaultModel: 'local-default' };
jest.mock('../../config', () => ({ ...jest.requireActual('../../config'), getConfig: () => mockConfig }));
type OnUsage = (u: { model: string; promptTokens: number; completionTokens: number; costUsdMicros?: number }) => void;
const createdClients: Array<{ onUsage?: OnUsage }> = [];
jest.mock('../../llm', () => ({
    createClient: (cfg: { onUsage?: OnUsage } = {}) => { createdClients.push(cfg); return { __cfg: cfg }; },
    LLMClient: class { derive(): unknown { return this; } },
}));

import { resolveRoleClient, clearGlobalRolesCache } from '../model-role-resolver';
import { clearCostRateCache } from '../cost/cost-ledger-service';
import { resetKeyValueStoreForTests } from '../../storage';
import { resetConfig } from '../../config/env';
import type { ExternalKeysRepository } from '../../data/repositories/external-keys-repo';

const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const recordUsage = jest.fn(async (_r: Record<string, unknown>) => undefined);
const userRepo = {
    getByUserAndProvider: jest.fn(async () => ({ providerId: 'openrouter', authMethod: 'api_key', enabled: true, isActive: true, baseUrl: 'https://openrouter.ai/api/v1' })),
    decryptKey: jest.fn(async () => 'sk-user-plain'),
    recordUsage,
} as unknown as ExternalKeysRepository;
const lastHook = (): OnUsage => { const h = createdClients[createdClients.length - 1].onUsage; if (!h) throw new Error('onUsage 없음'); return h; };
const dbRates = () => listAll.mockResolvedValue([
    { kind: 'llm.external', rate_key: 'openrouter:openai/gpt-4o', unit: 'token_in', usd_micros_per_unit: '1' },
    { kind: 'llm.external', rate_key: 'openrouter:openai/gpt-4o', unit: 'token_out', usd_micros_per_unit: '4' },
]);

const originalBackend = process.env.STORAGE_BACKEND;
beforeEach(() => {
    process.env.STORAGE_BACKEND = 'memory'; resetConfig(); resetKeyValueStoreForTests();
    clearCostRateCache(); clearGlobalRolesCache(); listAll.mockReset(); listAll.mockResolvedValue([]);
    inserted.length = 0; createdClients.length = 0; serverKeyUsage.length = 0; recordUsage.mockClear();
    delete process.env.OMK_PLANNER_MODEL;
});
afterEach(() => {
    if (originalBackend === undefined) delete process.env.STORAGE_BACKEND; else process.env.STORAGE_BACKEND = originalBackend;
    delete process.env.OMK_PLANNER_MODEL;
    resetConfig();
});

async function byokPlannerHook(): Promise<OnUsage> {
    const r = await resolveRoleClient('planner', { userId: 'u1', userMappingLookup: { getRoleModel: async () => 'openrouter:openai/gpt-4o' }, externalKeysRepo: userRepo });
    expect(r.source).toBe('user');
    return lastHook();
}

describe('BYOK 역할 경로 — 사용량 표 금액 = 원장 금액', () => {
    test('DB 단가로 매긴 원장 합계를 사용량 표에 적는다(종전 0)', async () => {
        dbRates();
        (await byokPlannerHook())({ model: 'openai/gpt-4o', promptTokens: 1000, completionTokens: 500 });
        await settle();
        expect(recordUsage).toHaveBeenCalledTimes(1);
        expect(recordUsage.mock.calls[0][0]).toMatchObject({ userId: 'u1', providerId: 'openrouter', modelId: 'openai/gpt-4o', inputTokens: 1000, outputTokens: 500, costUsdMicros: 3000 });
        expect(inserted.reduce((n, r) => n + r.costUsdMicros, 0)).toBe(3000);
        expect(inserted.map((r) => [r.feature, r.costOwner])).toEqual([['role:planner', 'byok'], ['role:planner', 'byok']]);
    });
    test('공급자 확정 비용이 훅에 실리면 두 표가 그 값을 쓴다(종전 버려짐)', async () => {
        dbRates();
        (await byokPlannerHook())({ model: 'openai/gpt-4o', promptTokens: 1000, completionTokens: 500, costUsdMicros: 999 });
        await settle();
        expect(recordUsage.mock.calls[0][0]).toMatchObject({ costUsdMicros: 999 });
        expect(inserted).toEqual([expect.objectContaining({ quantity: 1500, costUsdMicros: 999, meta: expect.objectContaining({ rateSource: 'direct' }) })]);
    });
    test('호출 1회 = 원장 이벤트 1건 + 사용량 표 1행(중복 없음), 호출마다 다른 이벤트', async () => {
        const hook = await byokPlannerHook();
        hook({ model: 'openai/gpt-4o', promptTokens: 10, completionTokens: 5 });
        hook({ model: 'openai/gpt-4o', promptTokens: 20, completionTokens: 5 });
        await settle();
        expect(recordUsage).toHaveBeenCalledTimes(2);
        expect(inserted).toHaveLength(4);
        expect(new Set(inserted.map((r) => String(r.idempotencyKey).replace(/:[^:]+$/, ''))).size).toBe(2);
    });
    test('사용량 표 쓰기가 실패해도 훅은 던지지 않고 원장은 남는다', async () => {
        recordUsage.mockRejectedValueOnce(new Error('db down'));
        const hook = await byokPlannerHook();
        expect(() => hook({ model: 'openai/gpt-4o', promptTokens: 10, completionTokens: 5 })).not.toThrow();
        await settle();
        expect(inserted).toHaveLength(2);
    });
});

describe('서버 공용 키 역할 경로 — 원장만(사용량 표에 금액 열 없음)', () => {
    test('확정 비용을 원장에 싣고, 서버 키 사용량 표·상한 카운터는 토큰만 한 번씩', async () => {
        process.env.OMK_PLANNER_MODEL = 'openrouter:openai/gpt-4o';
        const serverRepo = {
            get: jest.fn(async () => ({ providerId: 'openrouter', baseUrl: null, isActive: true, dailyTokenLimit: 100000, monthlyTokenLimit: null })),
            decryptKey: jest.fn(async () => 'sk-server-plain'),
            recordUsage: jest.fn(async () => undefined),
        };
        const r = await resolveRoleClient('planner', { serverKeysRepo: serverRepo as never });
        expect(r.source).toBe('global');
        lastHook()({ model: 'openai/gpt-4o', promptTokens: 100, completionTokens: 20, costUsdMicros: 77 });
        await settle();
        expect(inserted).toEqual([expect.objectContaining({ costOwner: 'server', costUsdMicros: 77, feature: 'role:planner' })]);
        expect(serverRepo.recordUsage).toHaveBeenCalledTimes(1);
        expect(serverRepo.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'openrouter', inputTokens: 100, outputTokens: 20 }));
        expect(serverKeyUsage).toEqual([['openrouter', 120]]);
        expect(recordUsage).not.toHaveBeenCalled();
    });
});
