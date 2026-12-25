/**
 * @module data/repositories/rsi-metrics-repository
 * @description RSI 지표 집계 — 후보·거부·평가 비용·사람이 들인 시간·승격과 강등. 읽기만 한다. 비율은 rsi/metrics 가 계산한다.
 */
import { EVAL_TASK_KEY_PREFIX } from '../../config/evaluation-run';
import { RSI_NOTICE_VERSION } from '../../config/rsi';
import { LIVE_STATUSES } from '../../rsi/candidate-types';
import type { Observed } from '../../rsi/canary-rules';
import { SYSTEM_USER_ID } from '../../utils/user-id-validation';
import { BaseRepository } from './base-repository';
import { COLLECTED } from './rsi-collection-repository';
import type { CycleRow } from './rsi-cycle-repository';
import { APPROVAL_FLAG } from './rsi-promotion-repository';
import type { QueueRow, StageRecord } from './rsi-review-repository';

export interface FunnelCounts {
    proposed: number;
    /** 그 가운데 관리자가 직접 쓴 것 */
    manual: number;
    /** 이 기간에 승인된 것 가운데 쓴 관리자가 스스로 승인한 것 */
    self_approved: number;
    /** 그 기간에 판정이 끝난 후보와, 그 가운데 승인된 수 */
    judged: number;
    approved: number;
    waiting: number;
    /** 승인되지 못하고 만료된 것 — 승인됐던 것은 만료로 내려가도 demoted 에서 센다 */
    expired: number;
    demoted: number;
    auto_demoted: number;
}

export interface EvaluationTotals { runs: number; spent_tokens: number; fixes: number; breaks: number }
export interface TrendPoint { candidate_id: string; completed_at: Date; mean_diff: number; ci_low: number; ci_high: number }
export interface LoadCounts { finished_tasks: number; decided: number; decision_hours_median: number | null }
export interface DemotionRow { candidate_id: string; at: Date; previous: StageRecord | null; last: StageRecord; reasons: string[] | null }
export type LiveRow = Pick<QueueRow, 'id' | 'kind' | 'surface' | 'scope_type' | 'scope_id' | 'hypothesis' | 'manual' | 'merged' | 'stage' | 'canary_stage' | 'stage_changed_at' | 'paused_at' | 'expires_at'> & { observed: Observed | null };

const WITHIN = (column: string): string => `${column} > NOW() - make_interval(days => $1)`;

export interface ScopeLoadRow { surface: string; scope_type: string; scope_id: string; live: number; overflow: number; turns: number }

export class RsiMetricsRepository extends BaseRepository {
    async funnel(days: number): Promise<FunnelCounts> {
        const result = await this.query<FunnelCounts>(
            `WITH judged AS (SELECT DISTINCT candidate_id FROM rsi_gate_reports WHERE verdict <> 'hold' AND ${WITHIN('created_at')}),
                  down AS (SELECT history->-1->>'by' AS by FROM rsi_promotions WHERE stage = 'demoted' AND ${WITHIN('stage_changed_at')})
             SELECT (SELECT COUNT(*)::int FROM rsi_candidates WHERE ${WITHIN('created_at')}) AS proposed,
                    (SELECT COUNT(*)::int FROM rsi_candidates c JOIN rsi_manual_rubrics m ON m.rubric_id = c.rubric_id WHERE ${WITHIN('c.created_at')}) AS manual,
                    (SELECT COUNT(*)::int FROM rsi_promotions p WHERE ${WITHIN('p.approved_at')} AND ${APPROVAL_FLAG('self_approved')}) AS self_approved,
                    (SELECT COUNT(*)::int FROM judged) AS judged,
                    (SELECT COUNT(*)::int FROM judged JOIN rsi_promotions USING (candidate_id)) AS approved,
                    (SELECT COUNT(*)::int FROM rsi_candidates WHERE status = 'gated') AS waiting,
                    (SELECT COUNT(*)::int FROM rsi_candidates c WHERE status = 'expired' AND ${WITHIN('updated_at')} AND NOT EXISTS (SELECT 1 FROM rsi_promotions p WHERE p.candidate_id = c.id)) AS expired,
                    (SELECT COUNT(*)::int FROM down) AS demoted,
                    (SELECT COUNT(*)::int FROM down WHERE by LIKE 'system:%') AS auto_demoted`, [days]);
        return result.rows[0];
    }

    async rejections(days: number, limit: number): Promise<{ byStage: Array<{ stage: string; n: number }>; byReason: Array<{ reason: string; count: number }> }> {
        const [byStage, byReason] = await Promise.all([
            this.query<{ stage: string; n: number }>(`SELECT stage, COUNT(*)::int AS n FROM rsi_rejections WHERE ${WITHIN('created_at')} GROUP BY stage`, [days]),
            this.query<{ reason: string; count: number }>(
                `SELECT reason, COUNT(*)::int AS count FROM rsi_rejections, unnest(reasons) AS reason WHERE ${WITHIN('created_at')}
                  GROUP BY reason ORDER BY COUNT(*) DESC, reason LIMIT $2`, [days, limit]),
        ]);
        return { byStage: byStage.rows, byReason: byReason.rows };
    }

    /** 평가에 쓴 토큰은 끝내지 못한 실행과 연기 시험의 것도 센다 — 판정에 쓰지 않아도 실제로 쓴 비용이다. 실행 수도 그렇다. 고침·깨짐은 끝까지 잰 봉인만 센다 */
    async evaluationTotals(days: number): Promise<EvaluationTotals> {
        const result = await this.query<EvaluationTotals>(
            `SELECT COUNT(DISTINCT run_id)::int AS runs, COALESCE(SUM(spent_tokens), 0)::float8 AS spent_tokens,
                    COALESCE(SUM(fix_count) FILTER (WHERE split = 'sealed'), 0)::int AS fixes, COALESCE(SUM(break_count) FILTER (WHERE split = 'sealed'), 0)::int AS breaks
               FROM rsi_evaluations WHERE ${WITHIN('started_at')}`, [days]);
        return result.rows[0];
    }

    /** 봉인 점수의 추이 — 최근 limit 개를 오래된 것부터 */
    async sealedTrend(days: number, limit: number): Promise<TrendPoint[]> {
        const result = await this.query<TrendPoint>(
            `SELECT candidate_id, completed_at, mean_diff, ci_low, ci_high FROM rsi_evaluations
              WHERE split = 'sealed' AND status = 'completed' AND ${WITHIN('completed_at')} ORDER BY completed_at DESC, id DESC LIMIT $2`, [days, limit]);
        return result.rows.reverse();
    }

    /** 사람이 들인 일 — 끝난 작업 수(평가가 만든 작업은 뺀다)와, 승인 대기에 들어간 뒤 결정까지 걸린 시간 */
    async load(days: number): Promise<LoadCounts> {
        const result = await this.query<LoadCounts>(
            `WITH waited AS (
                SELECT candidate_id, candidate_hash, MIN(created_at) AS since FROM rsi_gate_reports WHERE verdict IN ('pass', 'review') GROUP BY candidate_id, candidate_hash
             ), decided AS (
                SELECT w.since, COALESCE(p.approved_at, r.created_at) AS at FROM waited w
                  LEFT JOIN rsi_promotions p USING (candidate_id)
                  LEFT JOIN rsi_rejections r ON r.candidate_hash = w.candidate_hash AND r.stage = 'admin' AND p.id IS NULL)
             SELECT (SELECT COUNT(*)::int FROM agent_tasks t WHERE t.status IN ('completed', 'failed', 'cancelled') AND ${WITHIN('t.completed_at')}
                        AND COALESCE(t.create_idempotency_key, '') NOT LIKE $2) AS finished_tasks,
                    COUNT(*)::int AS decided,
                    percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM at - since)::float8 / 3600) AS decision_hours_median
               FROM decided WHERE ${WITHIN('at')}`, [days, `${EVAL_TASK_KEY_PREFIX}%`]);
        return result.rows[0];
    }

    async lastCycle(): Promise<Omit<CycleRow, 'result'> | null> {
        const result = await this.query<Omit<CycleRow, 'result'>>(
            'SELECT id::text, trigger, status, budget_tokens, tokens_used, started_at, completed_at FROM rsi_cycles ORDER BY started_at DESC, id DESC LIMIT 1');
        return result.rows[0] ?? null;
    }

    async canaryParticipants(): Promise<number> {
        return (await this.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM rsi_canary_opt_ins')).rows[0]?.n ?? 0;
    }

    /** 지금 판의 고지를 본 사용자 수, 지금 신호를 모아도 되는 사용자 수, 켜져 있는 계정의 수(로그인할 수 없는 서버 내부 계정은 뺀다) — 누구인지는 내보내지 않는다 */
    async noticeSeen(): Promise<{ seen: number; collecting: number; total_active: number }> {
        const result = await this.query<{ seen: number; collecting: number; total_active: number }>(
            `SELECT COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM rsi_collection_prefs cp WHERE cp.user_id = u.id AND cp.notice_version >= $1))::int AS seen,
                    COUNT(*) FILTER (WHERE ${COLLECTED('u.id', 'NOW()')})::int AS collecting, COUNT(*)::int AS total_active
               FROM users u WHERE u.is_active AND u.id <> $2`, [RSI_NOTICE_VERSION, SYSTEM_USER_ID]);
        return result.rows[0] ?? { seen: 0, collecting: 0, total_active: 0 };
    }

    /** 승인됐거나 적용 중인 지침 — 넓은 것부터 */
    async listLive(): Promise<LiveRow[]> {
        const result = await this.query<LiveRow>(
            `SELECT c.id::text, c.kind, c.surface, c.scope_type, c.scope_id, c.hypothesis, m.rubric_id IS NOT NULL AS manual, COALESCE(m.merged, FALSE) AS merged, p.stage, p.canary_stage, p.stage_changed_at, p.paused_at, c.expires_at, p.observed
               FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id LEFT JOIN rsi_manual_rubrics m ON m.rubric_id = c.rubric_id
              WHERE p.stage = ANY($1::text[]) AND c.status = p.stage
              ORDER BY array_position($1::text[], p.stage) DESC, p.stage_changed_at DESC, p.id DESC`, [[...LIVE_STATUSES]]);
        return result.rows;
    }

    /**
     * 범위마다 적용 중인 지침의 수와, 그 범위의 지침이 걸린 채팅 턴·작업의 수(turns), 그 가운데 상한을 넘어 빠진 것이 있는 수(overflow). 많이 넘친 것부터.
     * 넘침은 지침이 실린 증거에만 있다 — 그 조건을 함께 적어 부분 인덱스(253)를 쓴다. 클라이언트는 한 질문의 이벤트마다 적으므로 끝난 것 하나만 세고,
     * 같은 표면의 지침에만 센다(클라이언트가 채팅·작업의 지침을 넘쳤다고 할 수 없다).
     */
    async guidanceScopes(days: number, limit: number): Promise<ScopeLoadRow[]> {
        const result = await this.query<ScopeLoadRow>(
            `WITH seen AS (SELECT e.id, e.surface, g.promotion_id, g.dropped FROM rsi_evidence e CROSS JOIN LATERAL (
                                SELECT i, FALSE FROM jsonb_array_elements_text(e.masked_payload->'guidance_ids') AS i UNION ALL SELECT i, TRUE FROM jsonb_array_elements_text(e.masked_payload->'guidance_dropped_ids') AS i
                            ) AS g(promotion_id, dropped)
                            WHERE e.masked_payload ? 'guidance_ids' AND (e.source = 'server' OR e.signal_type = 'task_outcome') AND e.ts > NOW() - make_interval(days => $1))
             SELECT c.surface, c.scope_type, c.scope_id, (COUNT(DISTINCT p.id) FILTER (WHERE p.stage IN ('canary', 'active') AND c.status = p.stage AND c.expires_at > NOW()))::int AS live,
                    (COUNT(DISTINCT d.id) FILTER (WHERE d.dropped))::int AS overflow, COUNT(DISTINCT d.id)::int AS turns
               FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id LEFT JOIN seen d ON d.promotion_id = p.id::text AND d.surface = c.surface
              GROUP BY c.surface, c.scope_type, c.scope_id
             HAVING COUNT(*) FILTER (WHERE d.dropped) > 0 OR COUNT(*) FILTER (WHERE p.stage IN ('canary', 'active') AND c.status = p.stage AND c.expires_at > NOW()) > 0
              ORDER BY overflow DESC, live DESC, c.surface, c.scope_type, c.scope_id LIMIT $2`, [days, limit]);
        return result.rows;
    }

    /** 강등 내역 — 새 것부터 */
    async listDemotions(days: number, limit: number): Promise<DemotionRow[]> {
        const result = await this.query<DemotionRow>(
            `SELECT p.candidate_id::text, p.stage_changed_at AS at, p.history->-2 AS previous, p.history->-1 AS last, r.reasons
               FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id LEFT JOIN rsi_rejections r ON r.candidate_hash = c.candidate_hash
              WHERE p.stage = 'demoted' AND ${WITHIN('p.stage_changed_at')} ORDER BY p.stage_changed_at DESC, p.id DESC LIMIT $2`, [days, limit]);
        return result.rows;
    }
}
