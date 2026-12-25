/**
 * RSI 지표 — 관리자 화면의 대시보드가 읽는 한 묶음. 뜻은 docs/rsi/protocol.md 4절.
 *
 * 나눌 것이 없는 비율은 0 이 아니라 null 이다 — 재지 못한 것과 0% 를 섞지 않는다.
 *
 * @module rsi/metrics
 */
import type { Pool } from 'pg';
import { CHAT_REQUESTS } from '../config/runtime-limits';
import { RSI_REVIEW } from '../config/rsi';
import { REJECTION_STAGES } from '../data/repositories/rsi-rejection-repository';
import { RsiMetricsRepository, type DemotionRow, type LiveRow } from '../data/repositories/rsi-metrics-repository';
import { RsiSuggestionRepository } from '../data/repositories/rsi-suggestion-repository';
import type { StageRecord } from '../data/repositories/rsi-review-repository';
import { publicObserved } from './canary-rules';
import { cycleBlockedBy } from './cycle';
import { listExpiringPromotions } from './expiry';
import { stepName } from './promotion';
import { originOf } from './review';
import { isCrowded } from './sleep-rules';

const ratio = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);
const stepOf = (r: StageRecord): string => stepName({ stage: r.stage, canaryStage: r.canary_stage ?? null });

const liveItem = (r: LiveRow) => ({
    candidate_id: r.id, kind: r.kind, surface: r.surface, scope: { type: r.scope_type, id: r.scope_id }, hypothesis: r.hypothesis, origin: originOf(r),
    step: r.stage && stepName({ stage: r.stage, canaryStage: r.canary_stage }), step_changed_at: r.stage_changed_at, paused_at: r.paused_at, expires_at: r.expires_at, observed: publicObserved(r.observed),
});

const demotionItem = (r: DemotionRow) => ({
    candidate_id: r.candidate_id, at: r.at, from: r.previous && stepOf(r.previous), by: r.last.by, reasons: r.last.reasons ?? r.reasons ?? [], note: r.last.reason ?? null, observed: r.last.observed ?? null,
});

export async function rsiMetrics(pool: Pool, days: number) {
    const repo = new RsiMetricsRepository(pool);
    const [funnel, rejections, evaluation, trend, load, lastCycle, participants, live, demotions, expiring, scopes, openSuggestions, notice, cycleBlocked] = await Promise.all([
        repo.funnel(days), repo.rejections(days, RSI_REVIEW.MAX_REASONS), repo.evaluationTotals(days), repo.sealedTrend(days, RSI_REVIEW.MAX_TREND), repo.load(days),
        repo.lastCycle(), repo.canaryParticipants(), repo.listLive(), repo.listDemotions(days, RSI_REVIEW.MAX_DEMOTIONS), listExpiringPromotions(pool),
        repo.guidanceScopes(days, RSI_REVIEW.MAX_SCOPES), new RsiSuggestionRepository(pool).countOpen(), repo.noticeSeen(), cycleBlockedBy(pool),
    ]);
    const { proposed, manual, self_approved, judged, approved, waiting, expired, demoted, auto_demoted } = funnel;
    return {
        days,
        candidates: { proposed, manual, judged, approved, self_approved, promotion_rate: ratio(approved, judged) },
        rejections: {
            total: rejections.byStage.reduce((sum, s) => sum + s.n, 0),
            by_stage: Object.fromEntries(REJECTION_STAGES.map((stage) => [stage, rejections.byStage.find((s) => s.stage === stage)?.n ?? 0])),
            by_reason: rejections.byReason,
        },
        evaluation: { ...evaluation, tokens_per_approval: ratio(evaluation.spent_tokens, approved), sealed_trend: trend },
        load: { proposals_per_task: ratio(proposed, load.finished_tasks), finished_tasks: load.finished_tasks, decision_hours_median: load.decision_hours_median, decided: load.decided, waiting, open_suggestions: openSuggestions.guidance, open_issues: openSuggestions.issues },
        last_cycle: lastCycle, cycle_blocked: cycleBlocked, notice,
        canary: { participants, no_baseline: CHAT_REQUESTS.ENABLED ? [] : ['chat' as const], paused: live.filter((r) => r.paused_at).length, live: live.map(liveItem), demotions: demotions.map(demotionItem),
            scopes: scopes.map((s) => ({ surface: s.surface, scope: { type: s.scope_type, id: s.scope_id }, live: s.live, overflow: s.overflow, turns: s.turns, crowded: isCrowded(s) })),
        },
        expiry: { expired, demoted, auto_demoted, expiring },
    };
}
