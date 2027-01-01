/**
 * ============================================================
 * Per-User Token Quota — KVStore(redis/memory) 기반
 * ============================================================
 *
 * 전역 in-memory tracker(usage-tracker.ts)의 "한 사용자가 소진하면 전체 차단" /
 * 멀티프로세스 N배 허용 / 재시작 리셋 문제를 해소하기 위한 per-user 쿼터.
 *
 * - calendar-bucketed fixed window (hour/week) — 멀티프로세스 정합 (공유 KVStore).
 *   bucket 키가 윈도우마다 고정이므로 incrBy + expire 가 race-free.
 * - 한도는 기존 LLM_HOURLY/WEEKLY_TOKEN_LIMIT 를 per-user 로 재해석. 0(기본)이면 한도 없이 사용량만 센다.
 * - fail-open: KVStore 장애 시 통과 (가용성 우선, 기존 tracker 패턴 일치).
 * - 비인증(guest/anon) 요청은 enforcement skip (guest-blocks-guest 방지).
 *
 * @module llm/user-quota
 */
import type { StoredTokens } from './stored-tokens';
import { getKeyValueStore } from '../storage';
import { getConfig } from '../config';
import { budgetedOrgsFor, clearOrgMembershipCache, activeOrgFor, membershipsFor, type BudgetedOrg } from '../services/org/membership-cache';
import { createLogger } from '../utils/logger';
import { quotaRemaining } from './usage-tracker';
import { QuotaExceededError, QUOTA_TYPE_WINDOW, type QuotaType, type QuotaWindow } from '../errors/quota-exceeded.error';
import { QuotaUnavailableError } from '../errors/quota-unavailable.error';
import { grantsFor, maybeCreateRollover, ensureOverageRequest, subjectGrantsFor } from '../services/cost/quota-grants';
import { effectiveUserLimits } from '../services/cost/quota-overrides';
import { QUOTA_GRANTS } from '../config/runtime-limits';
import { isPersistableUserId } from '../utils/user-id-validation';

const logger = createLogger('UserQuota');

const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
// 윈도우 경과 후 자동 정리 — 버킷 경계 직후에도 직전 버킷 조회가 가능하도록 윈도우의 2배 TTL.
const HOUR_TTL_MS = 2 * HOUR_MS;
const WEEK_TTL_MS = 2 * WEEK_MS;

function hourKey(userId: string, now: number): string {
    return `llmq:${userId}:h:${Math.floor(now / HOUR_MS)}`;
}
function weekKey(userId: string, now: number): string {
    return `llmq:${userId}:w:${Math.floor(now / WEEK_MS)}`;
}
/** 달력 월 버킷(UTC). 다음 달 말까지 보존(TTL 62일). */
function monthBucket(now: number): string {
    const d = new Date(now);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
function monthKey(userId: string, now: number): string {
    return `llmq:${userId}:m:${monthBucket(now)}`;
}
const MONTH_TTL_MS = 62 * 24 * 60 * 60 * 1000;

/**
 * 아직 원장에 없는 몫 — 주/월 버킷마다 시간 칸으로 나눠 센다. 정산 잡이 "원장 + 이 몫"과 버킷을 견준다.
 * 답을 기다리는 호출은 예약한 만큼, 끝난 호출은 쓴 만큼이고, 원장에 적힌 뒤에 내린다. 버킷과 이 몫은 늘 한 번에 같이 움직인다.
 * 끝내지 못하고 죽은 호출과 원장에 적지 못한 호출의 몫은 칸이 지나면 세지 않으므로 정산 잡이 원장에 맞춘다.
 * 한 호출이 걸릴 수 있는 시간(config/timeouts LLM_TIMEOUT_MAX_MS 20분)보다 넉넉한 칸이고, 지금 칸과 앞 칸, 시계가 앞선 프로세스가 쓰는 다음 칸을 센다.
 */
const HELD_SLOT_MS = 2 * HOUR_MS;
const HELD_TTL_MS = 3 * HELD_SLOT_MS;
function heldKey(bucketKey: string, now: number): string {
    return `${bucketKey}:held:${Math.floor(now / HELD_SLOT_MS)}`;
}
/** 버킷과 아직 원장에 없는 몫의 같은 순간의 값 */
export async function readBucket(bucketKey: string, now: number): Promise<{ bucket: number; held: number }> {
    const slots = [now - HELD_SLOT_MS, now, now + HELD_SLOT_MS].map((at) => heldKey(bucketKey, at));
    const [bucket, ...held] = await getKeyValueStore().getNumbers([bucketKey, ...slots]);
    return { bucket, held: held.reduce((sum, n) => sum + n, 0) };
}

/** 윈도우별 현재 버킷 id — grants·초과 요청 키와 동일 규약 (135). */
export function currentBucket(window: QuotaWindow, now: number): string {
    if (window === 'hourly') return String(Math.floor(now / HOUR_MS));
    if (window === 'weekly') return String(Math.floor(now / WEEK_MS));
    return monthBucket(now);
}

/** 정산 잡(services/cost/quota-reconcile-job)용 공개 헬퍼 */
export function weekBucketKey(userId: string, now: number): string { return weekKey(userId, now); }
export function monthBucketKey(userId: string, now: number): string { return monthKey(userId, now); }
export { WEEK_TTL_MS, MONTH_TTL_MS };
export function weekWindow(now: number): { from: Date; to: Date } {
    const start = Math.floor(now / WEEK_MS) * WEEK_MS;
    return { from: new Date(start), to: new Date(start + WEEK_MS) };
}
export function monthWindow(now: number): { from: Date; to: Date } {
    const d = new Date(now);
    const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    const to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
    return { from, to };
}

/** 윈도우별 현재 버킷이 넘어가는 시각(ms epoch, UTC) — 버킷 키(hourKey·weekKey·monthBucket)와 같은 경계 */
const WINDOW_RESET_AT: Record<QuotaWindow, (now: number) => number> = {
    hourly: (now) => (Math.floor(now / HOUR_MS) + 1) * HOUR_MS,
    weekly: (now) => weekWindow(now).to.getTime(),
    monthly: (now) => monthWindow(now).to.getTime(),
};
const MS_PER_SECOND = 1000;

/** 한도가 풀리는 시각 — 조회(getUserQuotaStatus 의 resetAt)와 초과 오류의 Retry-After 가 같은 식을 쓴다 */
export function quotaWindowResetAt(window: QuotaWindow, now: number): number {
    return WINDOW_RESET_AT[window](now);
}

/** 한도가 풀릴 때까지 남은 초 (올림, 최소 1) — QuotaExceededError.retryAfterSeconds */
export function secondsUntilQuotaReset(window: QuotaWindow, now: number): number {
    return Math.max(1, Math.ceil((quotaWindowResetAt(window, now) - now) / MS_PER_SECOND));
}

/** 한도 종류의 버킷 경계까지 남은 초를 담은 초과 오류 */
function quotaExceeded(quotaType: QuotaType, used: number, limit: number, now: number): QuotaExceededError {
    return new QuotaExceededError(quotaType, used, limit, secondsUntilQuotaReset(QUOTA_TYPE_WINDOW[quotaType], now));
}


/** 조직 예산 캐시는 services/org/membership-cache 로 통합(F22 Phase A) — 이름은 호출처 호환용으로 유지. */
export function clearOrgBudgetCache(): void { clearOrgMembershipCache(); }

/** 월 비용 버킷(USD micros, 136) — 원장 적재 시 누적(cost-ledger-service.recordCostAsync). */
export function costMonthKey(userId: string, now: number): string { return `costq:${userId}:m:${monthBucket(now)}`; }
export const COST_MONTH_TTL_MS = MONTH_TTL_MS;

/**
 * 조직 자체 월 버킷 — 접두가 사용자 버킷(`llmq:`·`costq:`)과 달라 사용자 id 와 충돌하지 않는다.
 * 탈퇴해도 조직 버킷의 이번 달 사용분은 남는다.
 */
export function orgMonthKey(orgId: string, now: number): string { return `llmqo:${orgId}:m:${monthBucket(now)}`; }
export function orgCostMonthKey(orgId: string, now: number): string { return `costqo:${orgId}:m:${monthBucket(now)}`; }

/** 청구 대상 조직 — 예산이 0 이면 판정은 건너뛰고 버킷만 쌓는다. */
export interface ChargeOrg { orgId: string; budget: number; costBudgetMicros: number }

/**
 * 요청 사용량을 쌓을 조직 **하나**. 활성 조직(멤버십 검증)이 있으면 그 조직, 없으면 가입이 가장 이른
 * 예산 조직, 둘 다 없으면 null. 하나만 고르므로 여러 조직 소속이어도 같은 사용량이 중복 집계되지 않는다.
 * 원장 org_id(cost-ledger-service)와 정산 잡이 같은 함수를 써 집계 기준이 하나다. 조회 실패는 fail-open(null 쪽).
 */
export async function chargeOrgFor(userId: string, now: number): Promise<ChargeOrg | null> {
    const budgeted = await budgetedOrgsFor(userId, now);
    const pick = (o: BudgetedOrg): ChargeOrg => ({ orgId: o.orgId, budget: o.budget, costBudgetMicros: o.costBudgetMicros });
    const active = await activeOrgFor(userId, now);
    if (active) {
        const b = budgeted.find((o) => o.orgId === active.orgId);
        return b ? pick(b) : { orgId: active.orgId, budget: 0, costBudgetMicros: 0 };
    }
    if (budgeted.length === 0) return null;
    for (const m of await membershipsFor(userId, now)) {
        const b = budgeted.find((o) => o.orgId === m.orgId);
        if (b) return pick(b);
    }
    return pick(budgeted[0]);
}

/** 조직 예산 + 조직 grants(월 버킷). */
async function orgEffectiveBudget(orgId: string, base: number, dimension: 'tokens' | 'cost_micros', now: number): Promise<number> {
    if (!(base > 0)) return base;
    return base + await subjectGrantsFor('org', orgId, dimension, 'monthly', monthBucket(now), now);
}

/**
 * 조직 월 예산 검사(127·136). 예산 이상이면 throw. 청구 대상 조직이 없으면 no-op. KV 장애는 fail-open.
 * 청구 대상 조직 하나(chargeOrgFor)의 자체 버킷으로 판정한다(reserve 가 이미 이 요청분을 올려 둔 값).
 * 판정 한도 = 조직 예산 + 조직 grants.
 */
export async function checkOrgBudget(userId: string, now: number): Promise<void> {
    const store = getKeyValueStore();
    const org = await chargeOrgFor(userId, now);
    if (!org) return;
    if (org.budget > 0) {
        const used = (await store.get<number>(orgMonthKey(org.orgId, now))) ?? 0;
        const limit = await orgEffectiveBudget(org.orgId, org.budget, 'tokens', now);
        if (typeof used === 'number' && used >= limit) throw quotaExceeded('org_monthly', used, limit, now);
    }
    if (org.costBudgetMicros > 0) {
        const used = (await store.get<number>(orgCostMonthKey(org.orgId, now))) ?? 0;
        const limit = await orgEffectiveBudget(org.orgId, org.costBudgetMicros, 'cost_micros', now);
        if (typeof used === 'number' && used >= limit) throw quotaExceeded('org_cost_monthly', used, limit, now);
    }
}

/**
 * 사용자 월 비용 예산(USER_MONTHLY_COST_BUDGET_MICROS, 0=무제한) — 원장 누적이 예산 이상이면 throw.
 * 예산은 사용자별 덮어쓰기를 따르고, 사용자 비용 grants 를 더한다.
 */
export async function checkUserCostBudget(userId: string, now: number): Promise<void> {
    const base = (await effectiveUserLimits(userId, now)).monthlyCostBudgetMicros;
    if (!(base > 0)) return;
    const budget = base + await subjectGrantsFor('user', userId, 'cost_micros', 'monthly', monthBucket(now), now);
    const used = (await getKeyValueStore().get<number>(costMonthKey(userId, now))) ?? 0;
    if (typeof used === 'number' && used >= budget) throw quotaExceeded('cost_monthly', used, budget, now);
}

/** 시간·주 유효 한도(승인된 추가분 포함)와 그 안의 추가분. 한도가 없으면(0) 둘 다 0 */
async function grantedLimits(userId: string, now: number): Promise<Record<'hourly' | 'weekly', { limit: number; granted: number }>> {
    const limits = await effectiveUserLimits(userId, now);
    const of = async (base: number, window: 'hourly' | 'weekly') => {
        const granted = base > 0 ? await grantsFor(userId, window, currentBucket(window, now), now) : 0;
        return { limit: base + granted, granted };
    };
    const [hourly, weekly] = await Promise.all([of(limits.hourlyTokenLimit, 'hourly'), of(limits.weeklyTokenLimit, 'weekly')]);
    return { hourly, weekly };
}

/** 조회용 윈도우 상태 — resetAt 은 현재 calendar bucket 이 넘어가는 시각(ms epoch). */
interface UserQuotaWindow {
    used: number;
    /** 승인된 추가분을 더한 한도 */
    limit: number;
    /** limit 안의 승인된 추가분 */
    granted: number;
    /** 한도가 없으면 null */
    remaining: number | null;
    resetAt: number;
}

interface UserQuotaStatus {
    hourly: UserQuotaWindow;
    weekly: UserQuotaWindow;
}

function toWindow(used: number, { limit, granted }: { limit: number; granted: number }, resetAt: number): UserQuotaWindow {
    return {
        used,
        limit,
        granted,
        remaining: quotaRemaining(limit, used),
        resetAt,
    };
}

/**
 * 현재 사용자의 쿼터 잔여 조회 — checkUserQuota 가 검사하는 것과 동일한 버킷·한도(승인된 추가분 포함)를 읽는다.
 *
 * 비인증(guest/anon) 이거나 KVStore 장애면 null (fail-open: 호출부는 표시를 생략).
 */
export async function getUserQuotaStatus(userId: string | undefined, now: number): Promise<UserQuotaStatus | null> {
    if (!isPersistableUserId(userId)) return null;

    try {
        const limits = await grantedLimits(userId, now);
        const store = getKeyValueStore();
        const [hUsed, wUsed] = await Promise.all([
            store.get<number>(hourKey(userId, now)),
            store.get<number>(weekKey(userId, now)),
        ]);
        return {
            hourly: toWindow(
                typeof hUsed === 'number' ? hUsed : 0,
                limits.hourly,
                quotaWindowResetAt('hourly', now),
            ),
            weekly: toWindow(
                typeof wUsed === 'number' ? wUsed : 0,
                limits.weekly,
                quotaWindowResetAt('weekly', now),
            ),
        };
    } catch (e) {
        logger.warn('per-user quota 조회 실패 (fail-open):', e);
        return null;
    }
}

/**
 * 사용량 기록 전 쿼터 검사. 이미 누적된 사용량이 한도(승인된 추가분 포함) 이상이면 throw.
 * (현재 요청 토큰은 선반영하지 않음 — 기존 soft-limit 동작과 일치.)
 */
export async function checkUserQuota(userId: string | undefined, now: number): Promise<void> {
    if (!isPersistableUserId(userId)) return; // 비인증 요청은 enforcement skip
    const cfg = getConfig();

    try {
        const { hourly: { limit: hourlyLimit }, weekly: { limit: weeklyLimit } } = await grantedLimits(userId, now);
        const store = getKeyValueStore();
        const [hUsed, wUsed] = await Promise.all([
            store.get<number>(hourKey(userId, now)),
            store.get<number>(weekKey(userId, now)),
        ]);
        const hourly = typeof hUsed === 'number' ? hUsed : 0;
        const weekly = typeof wUsed === 'number' ? wUsed : 0;

        if (hourlyLimit > 0 && hourly >= hourlyLimit) {
            throw quotaExceeded('hourly', hourly, hourlyLimit, now);
        }
        if (weeklyLimit > 0 && weekly >= weeklyLimit) {
            throw quotaExceeded('weekly', weekly, weeklyLimit, now);
        }
        await checkUserCostBudget(userId, now);
        await checkOrgBudget(userId, now);
    } catch (e) {
        if (e instanceof QuotaExceededError) throw e;
        if (cfg.quotaFailMode === 'closed') {
            const unavailable = new QuotaUnavailableError(e);
            logger.error(`per-user quota check 저장소 장애 — ${unavailable.internalMessage}:`, e); // 원문은 로그에만(message 는 공개 문구)
            throw unavailable;
        }
        logger.warn('per-user quota check 실패 (fail-open):', e);
    }
}

/** 예약 핸들 — settleUserQuota 로 실측 정산. keys 는 hour/week/month 버킷. */
export interface QuotaReservation {
    userId: string;
    estimate: number;
    /** held = 진행 중 예약을 세는 칸(정산 잡이 고치는 주/월 버킷만) */
    keys: AppliedKey[];
}
interface AppliedKey { key: string; ttlMs: number; held?: string }

/** 버킷과 아직 원장에 없는 몫을 한 번에 같이 움직인다. 반환값은 첫 버킷의 바뀐 뒤 값 */
async function move(applied: AppliedKey[], amount: number): Promise<number> {
    const [after] = await getKeyValueStore().incrByMany(applied.flatMap((a) => [
        { key: a.key, amount, ttlMs: a.ttlMs },
        ...(a.held ? [{ key: a.held, amount, ttlMs: HELD_TTL_MS }] : []),
    ]));
    return after;
}

/** 원장에 한 행이 적힐 때마다 그만큼을 내린다 — 정산은 행 단위로 합산하므로 모두 적힐 때까지 기다리면 먼저 적힌 행이 두 번 세인다. 적지 못한 몫은 그대로 둔다 */
function releaseAsStored(applied: AppliedKey[], stored: StoredTokens | undefined): void {
    const held = applied.flatMap((a) => a.held ?? []);
    if (held.length === 0) return;
    stored?.onAdd((tokens) => void getKeyValueStore().incrByMany(held.map((key) => ({ key, amount: -tokens, ttlMs: HELD_TTL_MS })))
        .catch((e) => logger.warn('원장에 적힌 몫 내리기 실패 (정산 잡이 맞춤):', e)));
}

/**
 * 원자적 예약(F25 PR-2): 추정 토큰을 hour→week→month 버킷에 incrBy 로 **선반영**하고, 증가 후 값이 한도를
 * 넘으면 지금까지 올린 만큼 환불하고 throw. 동시 N요청 중 한도를 넘는 요청은 자기 증가분의 결과값으로
 * 즉시 판정되므로 초과 통과가 불가능하다(종전 check-then-record 의 경쟁 창 제거).
 * 조직 월 예산은 청구 대상 조직 버킷에도 예약분을 올리고 그 버킷으로 판정한다. 한도는 사용자별 덮어쓰기를 따른다.
 * KV 장애: QUOTA_FAIL_MODE=open 이면 예약 없이 통과(estimate 0 핸들), closed 면 QuotaUnavailableError.
 */
export async function reserveUserQuota(userId: string | undefined, estimate: number, now: number): Promise<QuotaReservation | null> {
    if (!isPersistableUserId(userId)) return null;
    const cfg = getConfig();
    const est = Number.isFinite(estimate) && estimate > 0 ? Math.ceil(estimate) : 0;
    const weekBucket = String(Math.floor(now / WEEK_MS));
    const limits = await effectiveUserLimits(userId, now);
    const plan: Array<{ key: string; ttlMs: number; limit: number; type: 'hourly' | 'weekly' | null; bucket: string }> = [
        { key: hourKey(userId, now), ttlMs: HOUR_TTL_MS, limit: limits.hourlyTokenLimit, type: 'hourly', bucket: String(Math.floor(now / HOUR_MS)) },
        { key: weekKey(userId, now), ttlMs: WEEK_TTL_MS, limit: limits.weeklyTokenLimit, type: 'weekly', bucket: weekBucket },
        { key: monthKey(userId, now), ttlMs: MONTH_TTL_MS, limit: 0, type: null, bucket: monthBucket(now) },
    ];
    const applied: AppliedKey[] = [];
    const store = getKeyValueStore();
    try {
        for (const step of plan) {
            const entry: AppliedKey = { key: step.key, ttlMs: step.ttlMs, ...(step.type !== 'hourly' && { held: heldKey(step.key, now) }) };
            const after = est > 0 ? await move([entry], est) : ((await store.get<number>(step.key)) ?? 0);
            if (est > 0) applied.push(entry);
            const usedNum = typeof after === 'number' ? after : 0;
            if (!step.type || step.limit <= 0) continue;
            // 이월(135): 주 버킷의 첫 예약(증가 후 값 == est)이면 직전 주 미사용분을 grants 로 — 멱등
            if (step.type === 'weekly' && est > 0 && usedNum === est && QUOTA_GRANTS.ROLLOVER_RATIO > 0) {
                const prevUsed = (await store.get<number>(weekKey(userId, now - WEEK_MS))) ?? 0;
                await maybeCreateRollover(userId, 'weekly', step.bucket, step.limit, typeof prevUsed === 'number' ? prevUsed : 0);
            }
            const effectiveLimit = step.limit + (await grantsFor(userId, step.type, step.bucket, now));
            // 한도 판정은 "이 요청 포함" — est 가 0 이면 종전 checkUserQuota 와 같은 누적치 비교
            if (est > 0 ? usedNum > effectiveLimit : usedNum >= effectiveLimit) {
                await refund(applied, est);
                const err = quotaExceeded(step.type, Math.max(0, usedNum - est), effectiveLimit, now);
                if (QUOTA_GRANTS.OVERAGE_AUTO_REQUEST) {
                    err.approvalRequestId = await ensureOverageRequest(userId, step.type, step.bucket,
                        Math.ceil(step.limit * QUOTA_GRANTS.OVERAGE_AUTO_REQUEST_RATIO), 'auto', true);
                }
                throw err;
            }
        }
        // 조직 자체 월 버킷 — 청구 대상 조직에 이 요청분을 올린다. applied 에 넣어 환불·정산이 같은 경로를 탄다.
        if (est > 0) {
            const org = await chargeOrgFor(userId, now);
            if (org) {
                const ok = orgMonthKey(org.orgId, now);
                const entry: AppliedKey = { key: ok, ttlMs: MONTH_TTL_MS, held: heldKey(ok, now) };
                await move([entry], est);
                applied.push(entry);
            }
        }
        try {
            await checkUserCostBudget(userId, now);
            await checkOrgBudget(userId, now);
        } catch (e) {
            if (e instanceof QuotaExceededError) { await refund(applied, est); }
            throw e;
        }
        return { userId, estimate: est, keys: applied };
    } catch (e) {
        if (e instanceof QuotaExceededError) throw e;
        // 중간 실패(KV·청구 조직 조회) — 이미 올린 버킷은 되돌린다. 아래 두 분기 모두 예약 핸들을 돌려주지 않아
        // 정산이 이 증가분을 볼 수 없으므로, 남겨 두면 버킷이 영구히 부풀어 있다(환불 자체는 best-effort).
        await refund(applied, est);
        if (cfg.quotaFailMode === 'closed') {
            const unavailable = new QuotaUnavailableError(e);
            logger.error(`per-user quota 저장소 장애 — ${unavailable.internalMessage}:`, e); // 원문은 로그에만(message 는 공개 문구)
            throw unavailable;
        }
        logger.warn('per-user quota 예약 실패 (fail-open):', e);
        return { userId, estimate: 0, keys: [] };
    }
}

async function refund(applied: AppliedKey[], amount: number): Promise<void> {
    if (amount <= 0 || applied.length === 0) return;
    await move(applied, -amount).catch(() => undefined);
}

/**
 * 정산 — 예약분과 실측의 차이(actual - estimate)를 버킷에 반영한다(음수 가능). 실패·중단은 actual=0 으로
 * 호출해 전액 환불한다. stored 는 이 호출의 행이 원장에 적힐 때마다 그 토큰을 받는 곳 — 기다리지 않는다. fail-open.
 */
export async function settleUserQuota(reservation: QuotaReservation | null, actual: number, stored?: StoredTokens): Promise<void> {
    if (!reservation || reservation.keys.length === 0) {
        // 예약 없이 통과한 경우(비인증·fail-open) — 실측이 있으면 종전 기록 경로
        if (reservation && actual > 0) await recordUserUsage(reservation.userId, actual, Date.now(), stored);
        return;
    }
    const used = Math.max(0, Math.round(actual));
    try {
        if (used !== reservation.estimate) await move(reservation.keys, used - reservation.estimate);
        releaseAsStored(reservation.keys, stored);
    } catch (e) {
        logger.warn('per-user quota 정산 실패 (무시):', e);
    }
}

/**
 * 예약 없이 한도만 판정 — reserveUserQuota(예약 0)와 같은 판정(승인 grants·월 비용·조직 예산 포함, 누적치 ≥ 한도)이고
 * 버킷을 올리지 않는다(정산할 것도 없다). checkUserQuota 와 달리 자동 초과 요청(QUOTA_GRANTS.OVERAGE_AUTO_REQUEST)도 만든다.
 * 응답을 시작하기 전에 이미 소진된 한도를 거절할 때 쓴다(OpenAI 호환 스트리밍 — 헤더가 나간 뒤엔 상태를 못 바꾼다).
 * 실제 예약은 종전대로 LLMClient 가 한 번 한다.
 */
export async function assertUserQuotaAvailable(userId: string | undefined, now: number): Promise<void> {
    await reserveUserQuota(userId, 0, now);
}

/**
 * 사용량 기록 — hour/week/month 버킷에 토큰 누적 + TTL 설정. fire-and-forget 용 (fail-open).
 * stored(settleUserQuota 와 같음)를 주면 원장에 적힐 때까지 아직 원장에 없는 몫으로도 센다.
 */
export async function recordUserUsage(userId: string | undefined, tokens: number, now: number, stored?: StoredTokens): Promise<void> {
    if (!isPersistableUserId(userId)) return;
    if (!Number.isFinite(tokens) || tokens <= 0) return;

    try {
        const entry = (key: string, ttlMs: number): AppliedKey => ({ key, ttlMs, ...(stored && { held: heldKey(key, now) }) });
        const own = [{ key: hourKey(userId, now), ttlMs: HOUR_TTL_MS }, entry(weekKey(userId, now), WEEK_TTL_MS), entry(monthKey(userId, now), MONTH_TTL_MS)];
        await move(own, tokens);
        releaseAsStored(own, stored);
        const org = await chargeOrgFor(userId, now);
        if (org) {
            const orgs = [entry(orgMonthKey(org.orgId, now), MONTH_TTL_MS)];
            await move(orgs, tokens);
            releaseAsStored(orgs, stored);
        }
    } catch (e) {
        logger.warn('per-user quota record 실패 (무시):', e);
    }
}
