/**
 * 비용 원장 서비스 (F25 PR-1, 2026-09-17) — 단가 해석 + 원장 적재(fire-and-forget).
 *
 * 단가 해석 순서(DB > env/config > 0):
 *   1. cost_rates(kind, rate_key 정확 일치, unit)  2. cost_rates(kind, '*', unit)
 *   3. kind 별 코드 폴백 — llm.external 은 config/external-pricing 상수표, llm.local 은 env LOCAL_LLM_COST_*
 *   4. 0 (기록은 남기되 비용 0 — "미등록 = 무비용" 은 현행 동작과 같다)
 * 외부 모델·사용자 키(byok) 행은 meta.rateSource 로 그 단가의 근거를 남긴다 — 미등록(unpriced)의 0 은 무료가 아니고 명세서가 따로 보인다.
 * 단가 캐시는 60초(LOCAL_LLM_COST.RATE_CACHE_TTL_MS), 관리자 변경 시 clearCostRateCache().
 * 적재 실패는 warn 만 — 회계가 채팅을 죽이지 않는다.
 *
 * @module services/cost/cost-ledger-service
 */
import { randomUUID } from 'node:crypto';
import { createLogger } from '../../utils/logger';
import { getPool } from '../../data/models/unified-database';
import { CostRateRepository } from '../../data/repositories/cost-rate-repository';
import { CostLedgerRepository, type CostLedgerInsert } from '../../data/repositories/cost-ledger-repository';
import { COST_RATE_WILDCARD, RATE_SOURCE_UNPRICED, isCostKind, type CostKind, type CostOwner, type CostUnit } from '../../config/cost-kinds';
import { LOCAL_LLM_COST, STORAGE_GENERATED_COST } from '../../config/cost-defaults';
import { externalRateSource, getModelPricing } from '../../config/external-pricing';
import { getRequestId } from '../../utils/request-context';
import { getCostSessionId } from '../../utils/cost-attribution-context';
import { getKeyValueStore } from '../../storage';
import { costMonthKey, COST_MONTH_TTL_MS, chargeOrgFor, orgCostMonthKey } from '../../llm/user-quota';

const logger = createLogger('CostLedger');

/** 원장 귀속 컨텍스트 — 호출부가 아는 만큼만 채운다. */
export interface CostContext {
    feature?: string;
    sessionId?: string | null;
    agentId?: string | null;
    requestId?: string | null;
}

type RateTable = Map<string, number>; // `${kind}|${rateKey}|${unit}` → micros/unit
let rateCache: { at: number; table: RateTable } | null = null;

async function loadRates(now: number): Promise<RateTable> {
    if (rateCache && now - rateCache.at < LOCAL_LLM_COST.RATE_CACHE_TTL_MS) return rateCache.table;
    const table: RateTable = new Map();
    try {
        for (const r of await new CostRateRepository(getPool()).listAll()) {
            table.set(`${r.kind}|${r.rate_key}|${r.unit}`, Number(r.usd_micros_per_unit));
        }
    } catch (e) {
        logger.warn('단가표 조회 실패 (코드 폴백 사용):', e);
    }
    rateCache = { at: now, table };
    return table;
}

export function clearCostRateCache(): void { rateCache = null; }

/** PURE: 코드 폴백 단가 (micros/unit). USD per 1M tokens 는 곧 micros/token. */
export function fallbackRate(kind: CostKind, rateKey: string, unit: CostUnit): number {
    if (kind === 'llm.local') {
        if (unit === 'token_in') return LOCAL_LLM_COST.INPUT_USD_PER_1M;
        if (unit === 'token_out') return LOCAL_LLM_COST.OUTPUT_USD_PER_1M;
        return 0;
    }
    if (kind === 'llm.external') {
        const idx = rateKey.indexOf(':');
        if (idx <= 0) return 0;
        const p = getModelPricing(rateKey.slice(0, idx), rateKey.slice(idx + 1));
        if (!p) return 0;
        if (unit === 'token_in') return p.input;
        if (unit === 'token_out') return p.output;
        if (unit === 'token_think') return p.thinking ?? p.output;
    }
    if (kind === 'storage.generated' && unit === 'gb_day') {
        // env 는 USD/GB·일 — micros/unit 으로 환산(1 USD = 1e6 micros)
        return STORAGE_GENERATED_COST.USD_PER_GB_DAY * 1_000_000;
    }
    return 0;
}

/**
 * 원장 행의 단가 근거(meta.rateSource) — 공급자 확정 비용 · DB 단가표(정확/와일드카드) · 코드 상수표(외부 모델/공급자 기본) ·
 * 코드·env 폴백(0 초과) · 미등록. 미등록(unpriced)의 0 은 무료가 아니다 — DB 에 0 으로 등록한 것(db_*)만 명시적 0 이다.
 */
export type RateSource = 'direct' | 'db_exact' | 'db_wildcard' | 'catalog_model' | 'catalog_provider' | 'config' | typeof RATE_SOURCE_UNPRICED;

/** PURE: 표 → 단가와 근거 (정확 일치 → 와일드카드 → 폴백). */
function rateWithSource(table: RateTable, kind: CostKind, rateKey: string, unit: CostUnit): { rate: number; source: RateSource } {
    const exact = table.get(`${kind}|${rateKey}|${unit}`);
    if (exact !== undefined) return { rate: exact, source: 'db_exact' };
    const wild = table.get(`${kind}|${COST_RATE_WILDCARD}|${unit}`);
    if (wild !== undefined) return { rate: wild, source: 'db_wildcard' };
    const rate = fallbackRate(kind, rateKey, unit);
    if (kind === 'llm.external') return { rate, source: externalRateSource(rateKey) };
    return { rate, source: rate > 0 ? 'config' : RATE_SOURCE_UNPRICED };
}

/** 단가 근거를 남기는 행 — 외부 모델 전부와 사용자 키(byok)로 부른 호출(임베딩·재순위·미디어 등). 미등록과 명시적 0 을 원장에서 가른다. */
function recordsRateSource(entry: Pick<CostEntry, 'kind' | 'costOwner'>): boolean {
    return entry.kind === 'llm.external' || entry.costOwner === 'byok';
}

export function resolveRateFromTable(table: RateTable, kind: CostKind, rateKey: string, unit: CostUnit): number {
    return rateWithSource(table, kind, rateKey, unit).rate;
}

export async function resolveRate(kind: CostKind, rateKey: string, unit: CostUnit, now: number = Date.now()): Promise<number> {
    return resolveRateFromTable(await loadRates(now), kind, rateKey, unit);
}

export interface CostEntry {
    userId: string | undefined | null;
    kind: CostKind;
    rateKey: string;
    unit: CostUnit;
    quantity: number;
    costOwner: CostOwner;
    /** provider 가 준 확정 비용(micros) — 있으면 단가 계산 대신 채택 */
    directCostUsdMicros?: number;
    ctx?: CostContext;
    meta?: Record<string, unknown>;
    idempotencyKey?: string | null;
    occurredAt?: Date;
}

/** 원장 1행 적재 (fire-and-forget). quantity 0 은 기록하지 않는다. */
export function recordCost(entry: CostEntry): void {
    void recordCostAsync(entry, entry.occurredAt?.getTime()).catch((e) => logger.warn(`원장 적재 실패 (무시): ${entry.kind}/${entry.rateKey}`, e));
}

export async function recordCostAsync(entry: CostEntry, now: number = Date.now()): Promise<void> {
    if (!isCostKind(entry.kind) || !(entry.quantity > 0)) return;
    const userId = entry.userId && entry.userId !== 'guest' ? String(entry.userId) : null;
    const { rate, source } = entry.directCostUsdMicros !== undefined
        ? { rate: entry.directCostUsdMicros / entry.quantity, source: 'direct' as const }
        : rateWithSource(await loadRates(now), entry.kind, entry.rateKey, entry.unit);
    const cost = entry.directCostUsdMicros !== undefined ? Math.round(entry.directCostUsdMicros) : Math.round(rate * entry.quantity);
    // 조직 귀속: 쿼터와 같은 청구 대상 조직(활성 조직, 없으면 가입이 가장 이른 예산 조직)
    const orgId = userId ? (await chargeOrgFor(userId, now))?.orgId ?? null : null;
    const row: CostLedgerInsert = {
        userId, orgId, kind: entry.kind, rateKey: entry.rateKey, unit: entry.unit, quantity: entry.quantity,
        usdMicrosPerUnit: rate, costUsdMicros: cost, costOwner: entry.costOwner,
        agentId: entry.ctx?.agentId ?? null, sessionId: entry.ctx?.sessionId ?? getCostSessionId() ?? null,
        requestId: entry.ctx?.requestId ?? getRequestId() ?? null, feature: entry.ctx?.feature ?? null,
        meta: recordsRateSource(entry) ? { ...entry.meta, rateSource: source } : entry.meta,
        idempotencyKey: entry.idempotencyKey ?? null, occurredAt: entry.occurredAt,
    };
    const inserted = await new CostLedgerRepository(getPool()).insert(row);
    // 월 비용 버킷(136) — 사용자·조직 비용 예산 검사 재료. cost_owner 가 byok(사용자 본인 과금)여도 예산 관점에선 지출이다.
    // 멱등 키 충돌로 원장에 안 들어간 중복은 버킷에도 더하지 않는다(키 없는 행은 항상 들어가므로 종전과 같다).
    if (inserted !== false && userId && cost > 0) {
        try {
            const store = getKeyValueStore();
            const k = costMonthKey(userId, now);
            await store.incrBy(k, cost); await store.expire(k, COST_MONTH_TTL_MS);
            if (orgId) { const ok = orgCostMonthKey(orgId, now); await store.incrBy(ok, cost); await store.expire(ok, COST_MONTH_TTL_MS); }
        } catch (e) { logger.warn('월 비용 버킷 누적 실패 (무시):', e); }
    }
}

/** LLM 토큰 비용 — 입력·출력(·사고) 토큰을 unit 별 행으로 적재. 로컬은 kind llm.local(rate_key=모델 id), 외부는 llm.external(rate_key=fullId). */
export function recordLlmCost(input: {
    userId: string | undefined | null;
    model: string;            // 로컬 bare id 또는 외부 fullId('provider:model')
    external: boolean;
    promptTokens: number;
    completionTokens: number;
    thinkingTokens?: number;
    costOwner: CostOwner;
    /** provider 가 준 확정 비용(micros, 합계) — 출력 토큰 행에 실린다 */
    directCostUsdMicros?: number;
    ctx?: CostContext;
    /** 같은 계측 이벤트를 재전달하는 호출자는 같은 ID를 넘긴다. */
    usageEventId?: string;
}): void {
    const kind: CostKind = input.external ? 'llm.external' : 'llm.local';
    const eventId = input.usageEventId ?? randomUUID();
    const occurredAt = new Date();
    const record = (unit: CostUnit, quantity: number, directCostUsdMicros?: number, meta?: Record<string, unknown>): void => {
        recordCost({
            userId: input.userId, kind, rateKey: input.model, costOwner: input.costOwner, ctx: input.ctx,
            unit, quantity, directCostUsdMicros, meta, occurredAt, idempotencyKey: `llm:${eventId}:${unit}`,
        });
    };
    if (input.directCostUsdMicros !== undefined) {
        // 확정 비용은 한 행으로 기록한다. 이 행의 수량은 전체 토큰이다.
        record('token_out', input.promptTokens + input.completionTokens + (input.thinkingTokens ?? 0),
            input.directCostUsdMicros, { promptTokens: input.promptTokens, completionTokens: input.completionTokens });
        return;
    }
    record('token_in', input.promptTokens);
    record('token_out', input.completionTokens);
    if (input.thinkingTokens) record('token_think', input.thinkingTokens);
}
