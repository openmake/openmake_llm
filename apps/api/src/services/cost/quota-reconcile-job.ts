/**
 * 쿼터 정산 잡 (F25 PR-2) — 주/월 KV 버킷을 원장(cost_ledger, kind llm.local) 합계에 맞춰 예약 잔존·누수를 교정한다.
 * 크래시로 settle 이 빠지면 예약분이 버킷에 남는데, 시간 버킷은 TTL 로 소멸하지만 주/월은 오래 남는다.
 * 맞출 값은 "원장 합계 + 아직 원장에 없는 몫"이다 — 답을 기다리는 호출의 예약과, 끝났지만 원장에 적히는 중인 호출의 몫이 남는다.
 * 재는 동안 버킷이 움직인 사용자는 다시 재고, 버킷이 잰 값 그대로일 때만 바꾼다 — 여러 프로세스가 함께 돌아도 한 번만 고쳐진다.
 * 원장 합계가 0 인 사용자는 건드리지 않는다(면제·미기록 경로 보호). QUOTA_RECONCILE_ENABLED=false 로 끔.
 * @module services/cost/quota-reconcile-job
 */
import { createLogger } from '../../utils/logger';
import { getPool } from '../../data/models/unified-database';
import { getKeyValueStore } from '../../storage';
import { QUOTA_RESERVE } from '../../config/runtime-limits';
import { readBucket, weekBucketKey, monthBucketKey, WEEK_TTL_MS, MONTH_TTL_MS, weekWindow, monthWindow, orgMonthKey } from '../../llm/user-quota';
import { materializeMonth, currentMonth } from './statement-service';

const logger = createLogger('QuotaReconcile');
let timer: NodeJS.Timeout | null = null;

interface Row { user_id: string; tokens: string }

async function sumLocalTokens(from: Date, to: Date): Promise<Row[]> {
    const r = await getPool().query<Row>(
        `SELECT user_id, SUM(quantity)::text AS tokens FROM cost_ledger
         WHERE kind = 'llm.local' AND unit IN ('token_in', 'token_out') AND user_id IS NOT NULL
           AND occurred_at >= $1 AND occurred_at < $2
         GROUP BY user_id`,
        [from.toISOString(), to.toISOString()],
    );
    return r.rows;
}

/** 조직 자체 월 버킷 재료 — 원장 org_id(청구 대상 조직) 기준 합계. */
async function sumLocalTokensByOrg(from: Date, to: Date): Promise<Array<{ org_id: string; tokens: string }>> {
    const r = await getPool().query<{ org_id: string; tokens: string }>(
        `SELECT org_id, SUM(quantity)::text AS tokens FROM cost_ledger
         WHERE kind = 'llm.local' AND unit IN ('token_in', 'token_out') AND org_id IS NOT NULL
           AND occurred_at >= $1 AND occurred_at < $2
         GROUP BY org_id`,
        [from.toISOString(), to.toISOString()],
    );
    return r.rows;
}

/** 원장과 버킷을 견주는 앞뒤로 두는 틈(ms) — 원장에 막 적힌 호출이 제 몫을 내릴 시간 */
const SETTLE_GAP_MS = 2_000;
/** 재는 동안 움직인 사용자를 다시 재는 횟수(처음 포함) */
const ATTEMPTS = 3;

interface Window { sums: () => Promise<Map<string, number>>; key: (id: string) => string; ttl: number }

const toSums = (rows: Array<{ id: string; tokens: string }>): Map<string, number> =>
    new Map(rows.map((r) => [r.id, Math.round(Number(r.tokens))] as const).filter(([, tokens]) => tokens > 0));

async function reconcileWindow(w: Window, clock: () => number, gapMs: number): Promise<number> {
    const store = getKeyValueStore();
    // 잴 때마다 시각을 다시 본다 — 도는 사이 새 시간 칸에 올린 예약도 센다
    const measure = (id: string) => readBucket(w.key(id), clock());
    const gap = () => new Promise<void>((resolve) => { setTimeout(resolve, gapMs).unref(); });
    let updated = 0;
    let only: Set<string> | null = null;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const before = new Map<string, { bucket: number; held: number }>();
        for (const [id, tokens] of await w.sums()) {
            if (only && !only.has(id)) continue;
            const m = await measure(id);
            if (m.bucket !== tokens + m.held) before.set(id, m);
        }
        if (before.size === 0) return updated;
        await gap();
        const sums = await w.sums();
        await gap();
        only = new Set();
        for (const [id, was] of before) {
            const m = await measure(id);
            if (m.bucket !== was.bucket || m.held !== was.held) { only.add(id); continue; }
            const expected = (sums.get(id) ?? 0) + m.held;
            if (expected === m.bucket) continue;
            if (await store.compareAndSet(w.key(id), m.bucket, expected, w.ttl)) updated++;
            else only.add(id);
        }
        if (only.size === 0) return updated;
    }
    logger.debug(`쿼터 버킷 정산 보류 ${only?.size ?? 0}건 — 재는 동안 계속 쓰이고 있다(다음 주기)`);
    return updated;
}

/** 1회 정산 — 반환은 고친 버킷 수. 조직 자체 월 버킷도 원장(org_id = 청구 대상 조직)으로 교정한다. */
export async function reconcileQuotaBuckets(clock: () => number = Date.now, gapMs: number = SETTLE_GAP_MS): Promise<number> {
    const now = clock();
    const users = (range: { from: Date; to: Date }) => async () =>
        toSums((await sumLocalTokens(range.from, range.to)).map((r) => ({ id: r.user_id, tokens: r.tokens })));
    const month = monthWindow(now);
    const windows: Window[] = [
        { sums: users(weekWindow(now)), key: (u) => weekBucketKey(u, now), ttl: WEEK_TTL_MS },
        { sums: users(month), key: (u) => monthBucketKey(u, now), ttl: MONTH_TTL_MS },
        {
            sums: async () => toSums((await sumLocalTokensByOrg(month.from, month.to)).map((r) => ({ id: r.org_id, tokens: r.tokens }))),
            key: (o) => orgMonthKey(o, now), ttl: MONTH_TTL_MS,
        },
    ];
    let updated = 0;
    for (const w of windows) updated += await reconcileWindow(w, clock, gapMs);
    return updated;
}

export function startQuotaReconcileJob(): void {
    if (!QUOTA_RESERVE.RECONCILE_ENABLED || timer) return;
    const run = async () => {
        try {
            const n = await reconcileQuotaBuckets();
            if (n > 0) logger.info(`쿼터 버킷 정산 ${n}건`);
        } catch (e) {
            logger.warn('쿼터 정산 실패 (다음 주기 재시도):', e);
        }
        try {
            // 지난달 명세서 물질화(137) — 멱등 upsert 라 매 주기 반복해도 안전
            const d = new Date(); const prev = currentMonth(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
            await materializeMonth(prev);
        } catch (e) {
            logger.warn('명세서 물질화 실패 (다음 주기 재시도):', e);
        }
    };
    timer = setInterval(run, QUOTA_RESERVE.RECONCILE_INTERVAL_MS);
    timer.unref?.();
    void run();
}

export function stopQuotaReconcileJob(): void {
    if (timer) { clearInterval(timer); timer = null; }
}
