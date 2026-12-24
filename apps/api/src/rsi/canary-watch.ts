/**
 * 카나리 감시 — 적용 중인 지침이 실제 사용에서 나빠졌는지 보고, 나빠졌으면 자동으로 강등하고 알린다(docs/rsi/protocol.md 5절 "카나리 강등").
 *
 * 지침이 실린 턴·작업을 같은 사용자들이 같은 범위에서 지침 없이 끝낸 것과 견준다. 안전 규칙에 막힌 도구 호출은 표본과 관계없이 한 건이면 멈추고(관리자가
 * 재개하거나 강등한다), 여러 사용자에게서 났거나 기준선보다 뚜렷이 잦으면 내린다.
 * 주입이 꺼져 있으면 DB 를 읽지 않는다. 적용 중인 지침이 없으면 그것을 확인하는 조회 하나로 끝난다.
 * 견주는 규칙은 rsi/canary-rules, 기준은 config/rsi-gate 에 있고 모두 Ring 0 에 고정한다.
 *
 * @module rsi/canary-watch
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_CANARY_WATCH, type RsiCanaryStage } from '../config/rsi';
import { RSI_CANARY_LIMITS } from '../config/rsi-gate';
import { RsiCanaryWatchRepository, type WatchedPromotion } from '../data/repositories/rsi-canary-watch-repository';
import { getAuditService } from '../services/AuditService';
import { createLogger } from '../utils/logger';
import { judgeCanary, publicObserved, ratesOf, violationNote, type Observed } from './canary-rules';
import { modelInScope } from './guidance';
import { demotePromotion, pausePromotion, stepName } from './promotion';

const logger = createLogger('RsiCanary');
const DAY_MS = 86_400_000;

/** 감시가 내리거나 멈춘 것의 이름 — 이력·감사 기록·지표가 같은 이름을 쓴다 */
export const CANARY_ACTOR = 'system:canary';

/** 지금 단계의 대상 — 전체 적용은 모두다 */
const audienceOf = (p: WatchedPromotion): RsiCanaryStage => (p.stage === 'active' ? 'all' : p.canary_stage ?? 'all');

/** 기준선 — 한 번 세면 잠시 다시 쓴다. 새로 센 표본이 모자라면 앞서 충분히 센 것을 지킨다. 대상이 바뀌면 다른 사람들의 것이므로 버리고 다시 센다 */
async function baselineOf(repo: RsiCanaryWatchRepository, p: WatchedPromotion, now: number): Promise<Pick<Observed, 'baseline_tally' | 'baseline_at'>> {
    const { baseline_tally: kept = null, baseline_at: keptAt = null } = p.observed?.audience === audienceOf(p) ? p.observed : {};
    if (kept && keptAt && now - Date.parse(keptAt) < RSI_CANARY_WATCH.BASELINE_REFRESH_MS) return { baseline_tally: kept, baseline_at: keptAt };
    const since = new Date(p.canary_since.getTime() - RSI_CANARY_LIMITS.BASELINE_DAYS * DAY_MS);
    const models = p.scope_type === 'model' ? (await repo.listModels(p.surface, since)).filter((m) => modelInScope(p.scope_id, m)) : null;
    const tally = await repo.tallyBaseline(p, { since, safetyPolicies: RSI_CANARY_LIMITS.SAFETY_POLICIES, models });
    const better = !kept || tally.finished >= Math.min(kept.finished, RSI_CANARY_LIMITS.MIN_SAMPLES);
    return { baseline_tally: better ? tally : kept, baseline_at: new Date(now).toISOString() };
}

/** 지침 하나를 견준다. 강등했으면 true. 멈춘 것도 견준다 — 멈추기 전에 시작한 일에서 나쁜 결과가 더 나오면 강등한다 */
async function watchOne(pool: Pool, repo: RsiCanaryWatchRepository, p: WatchedPromotion): Promise<boolean> {
    const guided = await repo.tallyGuided(p, { windowDays: RSI_CANARY_LIMITS.WINDOW_DAYS, safetyPolicies: RSI_CANARY_LIMITS.SAFETY_POLICIES });
    if (guided.runs === 0 && guided.safety_events === 0) return false;
    const now = Date.parse(p.checked_at);
    const base = await baselineOf(repo, p, now);
    const feedback = await repo.tallyFeedback(p);
    const { violations, comparable, action } = judgeCanary(guided, base.baseline_tally);
    const observed: Observed = {
        since: p.stage_changed_at.toISOString(), observed_at: p.checked_at, state: violations.length > 0 ? 'breached' : comparable ? 'ok' : 'collecting',
        ...ratesOf(guided), baseline: base.baseline_tally && base.baseline_tally.runs > 0 ? ratesOf(base.baseline_tally) : null,
        audience: audienceOf(p), safety_events: guided.safety_events, safety_users: guided.safety_users, ...feedback, violations, ...base,
    };
    await repo.saveObserved(p.id, observed);
    if (action === 'none' || (action === 'pause' && p.paused_at)) return false;
    const note = violationNote(observed);
    const demotes = action === 'demote';
    // 다른 프로세스가 먼저 내렸거나 멈췄으면 false — 알림은 바꾼 쪽만 보낸다
    const changed = demotes
        ? await demotePromotion(pool, { id: p.id, by: CANARY_ACTOR, reason: note, ledger: { stage: 'canary', reasons: violations }, observed: publicObserved(observed) })
        : await pausePromotion(pool, { id: p.id, by: CANARY_ACTOR, reason: note, reasons: violations, observed: publicObserved(observed) });
    if (!changed) return false;
    const step = stepName({ stage: p.stage, canaryStage: p.canary_stage });
    await getAuditService().logAudit({
        action: demotes ? 'rsi.candidate_demoted' : 'rsi.candidate_paused', resourceType: 'rsi', resourceId: p.candidate_id,
        details: { by: CANARY_ACTOR, reason: note, reasons: violations, from: step, step: demotes ? 'demoted' : step, samples: observed.samples, baseline: observed.baseline },
    });
    return demotes;
}

/** 적용 중인 지침을 모두 한 번씩 견준다. 강등한 수를 돌려준다. 하나가 실패해도 나머지는 본다. */
export async function watchCanaries(pool: Pool): Promise<number> {
    const { enabled, injectionEnabled } = getConfig().rsi;
    if (!enabled || !injectionEnabled) return 0;
    const repo = new RsiCanaryWatchRepository(pool);
    let demoted = 0;
    for (const p of await repo.listWatched()) {
        try {
            if (await watchOne(pool, repo, p)) demoted++;
        } catch (e) {
            logger.warn(`승격 ${p.id} 감시 실패(다음 회차에 재시도): ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    return demoted;
}

/** 감시의 한 회차 — 증거 수집의 회차 뒤에 부른다. RSI_CANARY_WATCH.INTERVAL_MS 마다 한 번만 돌고, 던지지 않는다. */
export function createCanaryTick(getPool: () => Pool): () => Promise<void> {
    let nextAt = 0;
    return async () => {
        if (Date.now() < nextAt) return;
        nextAt = Date.now() + RSI_CANARY_WATCH.INTERVAL_MS;
        try {
            await watchCanaries(getPool());
        } catch (e) {
            logger.warn(`카나리 감시 실패(다음 회차에 재시도): ${e instanceof Error ? e.message : String(e)}`);
        }
    };
}
