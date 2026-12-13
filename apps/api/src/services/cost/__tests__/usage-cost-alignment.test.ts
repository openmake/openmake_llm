/**
 * 사용량 표(external_provider_usage) 금액 = 비용 원장 금액 — 단가 해석 일원화(rate-alignment, 2026-12-13 보고서 4절 D).
 *
 * 종전: 채팅은 코드 상수표만 보고(DB 단가 무시) 합계를 한 번 반올림했고, 역할·오케스트레이터 경로는 금액을 넘기지 않아 늘 0 이었다.
 * 지금: recordByokCallUsage 가 원장(recordLlmCost)이 매긴 금액 합계를 그대로 사용량 표에 적는다 — 확정 비용 → DB 정확 → DB 와일드카드 →
 * 상수표 → 0, 행(token_in/out/think)마다 반올림. 한 이벤트는 단가표를 한 번 읽는다.
 */
type Row = { kind: string; rateKey: string; unit: string; quantity: number; usdMicrosPerUnit: number; costUsdMicros: number; feature: string | null; requestId: string | null; idempotencyKey: string | null; meta?: Record<string, unknown> };
const listAll = jest.fn(async () => [] as Array<{ kind: string; rate_key: string; unit: string; usd_micros_per_unit: string }>);
const inserted: Row[] = [];
const insert = jest.fn(async (row: Row) => { inserted.push(row); return true; });
jest.mock('../../../data/repositories/cost-rate-repository', () => ({ CostRateRepository: jest.fn().mockImplementation(() => ({ listAll })) }));
jest.mock('../../../data/repositories/cost-ledger-repository', () => ({ CostLedgerRepository: jest.fn().mockImplementation(() => ({ insert })) }));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../org/membership-cache', () => ({
    activeOrgFor: async () => null, budgetedOrgsFor: async () => [], membershipsFor: async () => [], clearOrgMembershipCache: () => undefined,
}));

import { recordLlmCost, clearCostRateCache } from '../cost-ledger-service';
import { recordByokCallUsage, type ByokCallUsage } from '../byok-usage';
import { runWithRequestContext } from '../../../utils/request-context';
import { resetKeyValueStoreForTests } from '../../../storage';
import { resetConfig } from '../../../config/env';

const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const rate = (rate_key: string, unit: string, v: number) => ({ kind: 'llm.external', rate_key, unit, usd_micros_per_unit: String(v) });
const usageRepo = { recordUsage: jest.fn(async (_r: Record<string, unknown>) => undefined) };
const call = (o: Partial<ByokCallUsage> = {}): ByokCallUsage => ({ userId: 'u1', providerId: 'hasa', modelId: 'qwen4-35b-a3b', inputTokens: 1000, outputTokens: 500, feature: 'chat', ...o });
const ledgerSum = (rows: Row[] = inserted): number => rows.reduce((n, r) => n + r.costUsdMicros, 0);
const usageCost = (i = 0): unknown => usageRepo.recordUsage.mock.calls[i][0].costUsdMicros;

const originalBackend = process.env.STORAGE_BACKEND;
beforeEach(() => {
    process.env.STORAGE_BACKEND = 'memory'; resetConfig(); resetKeyValueStoreForTests();
    clearCostRateCache(); listAll.mockReset(); listAll.mockResolvedValue([]); insert.mockClear(); inserted.length = 0; usageRepo.recordUsage.mockClear();
});
afterEach(() => {
    if (originalBackend === undefined) delete process.env.STORAGE_BACKEND; else process.env.STORAGE_BACKEND = originalBackend;
    resetConfig();
});

describe('사용량 표 금액 = 원장 금액 (단가 근거별)', () => {
    test('DB 정확 단가가 상수표보다 우선한다 — 종전 채팅은 상수표(7,500)를 적어 원장(3,000)과 어긋났다', async () => {
        listAll.mockResolvedValue([rate('openrouter:openai/gpt-4o', 'token_in', 1), rate('openrouter:openai/gpt-4o', 'token_out', 4)]);
        await recordByokCallUsage(usageRepo, call({ providerId: 'openrouter', modelId: 'openai/gpt-4o' }));
        await settle();
        expect(usageCost()).toBe(3000);
        expect(ledgerSum()).toBe(3000);
        expect(inserted.map((r) => r.meta?.rateSource)).toEqual(['db_exact', 'db_exact']);
    });
    test('DB 와일드카드', async () => {
        listAll.mockResolvedValue([rate('*', 'token_in', 0.2), rate('*', 'token_out', 0.8)]);
        await recordByokCallUsage(usageRepo, call());
        await settle();
        expect(usageCost()).toBe(600);
        expect(ledgerSum()).toBe(600);
        expect(inserted.every((r) => r.meta?.rateSource === 'db_wildcard')).toBe(true);
    });
    test('명시적 0(DB 에 0 으로 등록)은 0 원이고 근거가 db_exact — 미등록과 원장에서 갈린다', async () => {
        listAll.mockResolvedValue([rate('hasa:qwen4-35b-a3b', 'token_in', 0), rate('hasa:qwen4-35b-a3b', 'token_out', 0)]);
        await recordByokCallUsage(usageRepo, call());
        await settle();
        expect(usageCost()).toBe(0);
        expect(inserted.map((r) => r.meta?.rateSource)).toEqual(['db_exact', 'db_exact']);
    });
    test('미등록은 0 원이고 근거가 unpriced — 사용량 표 0 은 같지만 원장이 무료가 아님을 남긴다', async () => {
        await recordByokCallUsage(usageRepo, call());
        await settle();
        expect(usageCost()).toBe(0);
        expect(inserted.map((r) => r.meta?.rateSource)).toEqual(['unpriced', 'unpriced']);
    });
    test('사용량 표에 원장과 같은 토큰·소요·종료 사유·오류 코드를 적는다', async () => {
        await recordByokCallUsage(usageRepo, call({ thinkingTokens: 7, durationMs: 42, finishReason: 'stop', errorCode: 'UPSTREAM_ERROR' }));
        expect(usageRepo.recordUsage).toHaveBeenCalledWith({
            userId: 'u1', providerId: 'hasa', modelId: 'qwen4-35b-a3b', inputTokens: 1000, outputTokens: 500, thinkingTokens: 7,
            costUsdMicros: 0, durationMs: 42, finishReason: 'stop', errorCode: 'UPSTREAM_ERROR',
        });
    });
});

describe('상수표 단가의 금액(종전 computeCostMicros 회귀를 원장 합계로)', () => {
    test.each([
        ['openrouter:anthropic/claude-sonnet-4.6', 100_000, 50_000, 0, 1_050_000, 'catalog_model'],
        ['openrouter:openai/gpt-4o-mini', 1_000_000, 100_000, 0, 210_000, 'catalog_model'],
        ['openrouter:deepseek/deepseek-v3', 1000, 1000, 0, 1_370, 'catalog_model'],
        ['openrouter:totally/unknown-model', 1000, 1000, 0, 18_000, 'catalog_provider'],
        ['anthropic:claude-sonnet-4-6', 1000, 1000, 0, 0, 'unpriced'],
        ['groq:llama-3.3-70b-versatile', 1000, 1000, 0, 0, 'unpriced'],
        ['local-llm:gemma4:e4b', 1000, 1000, 0, 0, 'unpriced'],
        // 사고 토큰: 상수표에 thinking 이 없으면 출력 단가 — 100×3 + 1000×15
        ['openrouter:anthropic/claude-sonnet-4.6', 100, 0, 1000, 15_300, 'catalog_model'],
        // 333 × 1.25 = 416.25 → 416 (정수)
        ['openrouter:google/gemini-2.5-pro', 333, 0, 0, 416, 'catalog_model'],
    ] as const)('%s in=%d out=%d think=%d → %d micros (%s)', async (model, promptTokens, completionTokens, thinkingTokens, expected, source) => {
        const total = await recordLlmCost({ userId: 'u1', model, external: true, costOwner: 'byok', promptTokens, completionTokens, thinkingTokens });
        await settle();
        expect(total).toBe(expected);
        expect(Number.isInteger(total)).toBe(true);
        expect(ledgerSum()).toBe(expected);
        expect(new Set(inserted.map((r) => r.meta?.rateSource))).toEqual(new Set([source]));
    });
    test('토큰 0 이면 행도 금액도 없다', async () => {
        const total = await recordLlmCost({ userId: 'u1', model: 'openrouter:anthropic/claude-sonnet-4.6', external: true, costOwner: 'byok', promptTokens: 0, completionTokens: 0 });
        await settle();
        expect(total).toBe(0);
        expect(inserted).toEqual([]);
    });
});

describe('반올림·토큰 단위', () => {
    test('행마다 반올림한다 — 0.5+0.5 는 원장 2 행이 각각 1 이라 2(종전 채팅 합계 반올림은 1)', async () => {
        listAll.mockResolvedValue([rate('hasa:m', 'token_in', 0.5), rate('hasa:m', 'token_out', 0.5)]);
        await recordByokCallUsage(usageRepo, call({ modelId: 'm', inputTokens: 1, outputTokens: 1 }));
        await settle();
        expect(inserted.map((r) => r.costUsdMicros)).toEqual([1, 1]);
        expect(usageCost()).toBe(2);
    });
    test('단가는 토큰당 micros(= 1M 토큰당 USD) — 입력·출력·사고가 각자 단위 행·단가로 매겨진다', async () => {
        listAll.mockResolvedValue([rate('hasa:m', 'token_in', 2.5), rate('hasa:m', 'token_out', 10), rate('hasa:m', 'token_think', 20)]);
        await recordByokCallUsage(usageRepo, call({ modelId: 'm', inputTokens: 1000, outputTokens: 100, thinkingTokens: 10 }));
        await settle();
        expect(inserted.map((r) => [r.unit, r.quantity, r.usdMicrosPerUnit, r.costUsdMicros])).toEqual([
            ['token_in', 1000, 2.5, 2500], ['token_out', 100, 10, 1000], ['token_think', 10, 20, 200],
        ]);
        expect(usageCost()).toBe(3700); // $0.0037
    });
    test('사고 토큰 단가가 DB 에 없으면 와일드카드 → 상수표 → 0 순(미등록 모델은 0, 근거 unpriced)', async () => {
        listAll.mockResolvedValue([rate('hasa:m', 'token_in', 1), rate('hasa:m', 'token_out', 1)]);
        await recordByokCallUsage(usageRepo, call({ modelId: 'm', inputTokens: 10, outputTokens: 10, thinkingTokens: 10 }));
        await settle();
        expect(inserted.find((r) => r.unit === 'token_think')).toMatchObject({ costUsdMicros: 0, meta: { rateSource: 'unpriced' } });
        expect(usageCost()).toBe(20);
    });
    test('한 이벤트의 행은 단가표를 한 번 읽어 같은 표로 값을 매긴다', async () => {
        listAll.mockResolvedValue([rate('hasa:m', 'token_in', 1), rate('hasa:m', 'token_out', 1), rate('hasa:m', 'token_think', 1)]);
        await recordByokCallUsage(usageRepo, call({ modelId: 'm', thinkingTokens: 5 }));
        await settle();
        expect(listAll).toHaveBeenCalledTimes(1);
        expect(inserted).toHaveLength(3);
    });
});

describe('직접 비용(공급자 확정 비용)', () => {
    beforeEach(() => listAll.mockResolvedValue([rate('hasa:qwen4-35b-a3b', 'token_in', 1), rate('hasa:qwen4-35b-a3b', 'token_out', 1)]));
    test('DB 단가보다 우선 — 원장 1 행(수량 = 전체 토큰)과 사용량 표가 같은 값', async () => {
        await recordByokCallUsage(usageRepo, call({ directCostUsdMicros: 12_345 }));
        await settle();
        expect(inserted).toEqual([expect.objectContaining({ unit: 'token_out', quantity: 1500, costUsdMicros: 12_345, meta: { promptTokens: 1000, completionTokens: 500, rateSource: 'direct' } })]);
        expect(usageCost()).toBe(12_345);
    });
    test('소수 micros 는 반올림해 두 표가 같다', async () => {
        await recordByokCallUsage(usageRepo, call({ directCostUsdMicros: 12.6 }));
        await settle();
        expect(ledgerSum()).toBe(13);
        expect(usageCost()).toBe(13);
    });
    test('공급자가 준 0 은 확정 0(direct) — 단가로 다시 매기지 않는다', async () => {
        await recordByokCallUsage(usageRepo, call({ directCostUsdMicros: 0 }));
        await settle();
        expect(inserted).toEqual([expect.objectContaining({ costUsdMicros: 0, meta: expect.objectContaining({ rateSource: 'direct' }) })]);
        expect(usageCost()).toBe(0);
    });
    test.each([[-5], [Number.NaN], [Number.POSITIVE_INFINITY]])('쓸 수 없는 값(%p)은 버리고 단가로 매긴다', async (bad) => {
        await recordByokCallUsage(usageRepo, call({ directCostUsdMicros: bad }));
        await settle();
        expect(inserted.map((r) => r.meta?.rateSource)).toEqual(['db_exact', 'db_exact']);
        expect(usageCost()).toBe(1500);
    });
    test('토큰 없이 받은 확정 비용은 원장에 실을 행이 없다 — 사용량 표도 같은 0(어긋나지 않게)', async () => {
        await recordByokCallUsage(usageRepo, call({ inputTokens: 0, outputTokens: 0, directCostUsdMicros: 500 }));
        await settle();
        expect(inserted).toEqual([]);
        expect(usageCost()).toBe(0);
    });
});

describe('채팅·역할 중복 없음 — 한 요청 안의 채팅 응답과 Planner 호출', () => {
    test('호출마다 원장 이벤트 1건·사용량 표 1행, 두 이벤트는 같은 요청 id 아래 서로 다른 이벤트이고 금액이 각자 맞다', async () => {
        listAll.mockResolvedValue([rate('*', 'token_in', 1), rate('*', 'token_out', 2)]);
        await runWithRequestContext({ requestId: 'req-1' }, async () => {
            await recordByokCallUsage(usageRepo, call({ feature: 'chat', inputTokens: 100, outputTokens: 10 }));
            await recordByokCallUsage(usageRepo, call({ feature: 'role:planner', inputTokens: 30, outputTokens: 3 }));
        });
        await settle();
        expect(usageRepo.recordUsage).toHaveBeenCalledTimes(2);
        const events = new Map<string, Row[]>();
        for (const r of inserted) {
            const ev = String(r.idempotencyKey).replace(/:[^:]+$/, '');
            events.set(ev, [...(events.get(ev) ?? []), r]);
        }
        expect(events.size).toBe(2);
        const byFeature = Object.fromEntries([...events.values()].map((rows) => [rows[0].feature, rows]));
        expect(Object.keys(byFeature).sort()).toEqual(['chat', 'role:planner']);
        expect(inserted.every((r) => r.requestId === 'req-1')).toBe(true);
        expect(ledgerSum(byFeature.chat)).toBe(120);
        expect(ledgerSum(byFeature['role:planner'])).toBe(36);
        expect([usageCost(0), usageCost(1)]).toEqual([120, 36]);
    });
});
