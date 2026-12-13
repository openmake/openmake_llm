/**
 * 채팅 경로 사용량 기록(recordExternalUsageFireAndForget) — 요청 1건에 원장 이벤트 1건 + 사용량 표 1행, 금액은 원장과 같다.
 * 종전에는 사용량 표 금액만 코드 상수표로 따로 계산해(DB 단가 무시) 원장과 어긋날 수 있었다(2026-12-13 보고서 4절 D).
 */
type Row = { unit: string; costUsdMicros: number; feature: string | null; idempotencyKey: string | null; meta?: Record<string, unknown> };
const listAll = jest.fn(async () => [] as Array<{ kind: string; rate_key: string; unit: string; usd_micros_per_unit: string }>);
const inserted: Row[] = [];
jest.mock('../../../data/repositories/cost-rate-repository', () => ({ CostRateRepository: jest.fn().mockImplementation(() => ({ listAll })) }));
jest.mock('../../../data/repositories/cost-ledger-repository', () => ({ CostLedgerRepository: jest.fn().mockImplementation(() => ({ insert: async (r: Row) => { inserted.push(r); return true; } })) }));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../org/membership-cache', () => ({
    activeOrgFor: async () => null, budgetedOrgsFor: async () => [], membershipsFor: async () => [], clearOrgMembershipCache: () => undefined,
}));

import { recordExternalUsageFireAndForget } from '../external-tool-exec';
import { clearCostRateCache } from '../../cost/cost-ledger-service';
import { resetKeyValueStoreForTests } from '../../../storage';
import { resetConfig } from '../../../config/env';
import type { ExternalProviderDeps } from '../external-provider-types';
import type { ResolvedProvider } from '../../../providers/provider-router';

const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const order: string[] = [];
const repo = {
    recordUsage: jest.fn(async (_r: Record<string, unknown>) => { order.push('usage'); }),
    touchLastUsed: jest.fn(async () => { order.push('touch'); }),
};
const deps = { providerRouter: { getExternalKeysRepo: () => repo } } as unknown as ExternalProviderDeps;
const resolved = { providerId: 'openrouter', modelId: 'openai/gpt-4o', fullId: 'openrouter:openai/gpt-4o' } as ResolvedProvider;
const base = { userId: 'u1', resolved, inputTokens: 1000, outputTokens: 500, durationMs: 9 };

const originalBackend = process.env.STORAGE_BACKEND;
beforeEach(() => {
    process.env.STORAGE_BACKEND = 'memory'; resetConfig(); resetKeyValueStoreForTests();
    clearCostRateCache(); listAll.mockReset(); listAll.mockResolvedValue([]); inserted.length = 0; order.length = 0;
    repo.recordUsage.mockClear(); repo.touchLastUsed.mockClear();
});
afterEach(() => {
    if (originalBackend === undefined) delete process.env.STORAGE_BACKEND; else process.env.STORAGE_BACKEND = originalBackend;
    resetConfig();
});

describe('채팅 사용량 기록 — 원장과 같은 금액', () => {
    test('DB 단가가 있으면 사용량 표도 그 값(종전: 상수표 7,500)', async () => {
        listAll.mockResolvedValue([
            { kind: 'llm.external', rate_key: 'openrouter:openai/gpt-4o', unit: 'token_in', usd_micros_per_unit: '1' },
            { kind: 'llm.external', rate_key: 'openrouter:openai/gpt-4o', unit: 'token_out', usd_micros_per_unit: '4' },
        ]);
        recordExternalUsageFireAndForget(deps, base);
        await settle();
        expect(repo.recordUsage).toHaveBeenCalledTimes(1);
        expect(repo.recordUsage.mock.calls[0][0]).toMatchObject({ userId: 'u1', providerId: 'openrouter', modelId: 'openai/gpt-4o', inputTokens: 1000, outputTokens: 500, costUsdMicros: 3000, durationMs: 9 });
        expect(inserted.reduce((n, r) => n + r.costUsdMicros, 0)).toBe(3000);
        expect(order).toEqual(['usage', 'touch']);
    });
    test('요청 1건 = 원장 이벤트 1건(행은 단위별) + 사용량 표 1행, feature chat', async () => {
        recordExternalUsageFireAndForget(deps, { ...base, errorCode: 'UPSTREAM_ERROR' });
        await settle();
        expect(new Set(inserted.map((r) => String(r.idempotencyKey).replace(/:[^:]+$/, ''))).size).toBe(1);
        expect(inserted.map((r) => [r.unit, r.feature])).toEqual([['token_in', 'chat'], ['token_out', 'chat']]);
        expect(repo.recordUsage).toHaveBeenCalledTimes(1);
        expect(repo.recordUsage.mock.calls[0][0]).toMatchObject({ errorCode: 'UPSTREAM_ERROR', costUsdMicros: 7500 });
    });
    test('공급자 확정 비용은 두 표에 같은 값, 쓸 수 없는 값(-1)은 버리고 단가로', async () => {
        recordExternalUsageFireAndForget(deps, { ...base, directCostUsdMicros: 4321 });
        await settle();
        expect(repo.recordUsage.mock.calls[0][0]).toMatchObject({ costUsdMicros: 4321 });
        expect(inserted).toEqual([expect.objectContaining({ costUsdMicros: 4321, meta: expect.objectContaining({ rateSource: 'direct' }) })]);
        inserted.length = 0;
        recordExternalUsageFireAndForget(deps, { ...base, directCostUsdMicros: -1 });
        await settle();
        expect(repo.recordUsage.mock.calls[1][0]).toMatchObject({ costUsdMicros: 7500 });
        expect(inserted.map((r) => r.meta?.rateSource)).toEqual(['catalog_model', 'catalog_model']);
    });
    test('비인증 사용자는 원장·사용량 표 모두 남기지 않는다', async () => {
        recordExternalUsageFireAndForget(deps, { ...base, userId: 'guest' });
        await settle();
        expect(inserted).toEqual([]);
        expect(repo.recordUsage).not.toHaveBeenCalled();
    });
    test('사용량 표 쓰기 실패는 삼키고 마지막 사용 시각은 갱신하지 않는다', async () => {
        repo.recordUsage.mockRejectedValueOnce(new Error('db down'));
        expect(() => recordExternalUsageFireAndForget(deps, base)).not.toThrow();
        await settle();
        expect(repo.touchLastUsed).not.toHaveBeenCalled();
        expect(inserted).toHaveLength(2);
    });
});
