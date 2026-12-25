/**
 * @module data/repositories/rsi-review-repository
 * @description 관리자 승인 화면의 조회 — 후보 큐와, 후보 하나의 근거·평가·판정·승격 기록. 읽기만 한다. 응답의 모양은 rsi/review 가 만든다.
 */
import type { RsiCanaryStage } from '../../config/rsi';
import { LIVE_STATUSES, PENDING_STATUSES, type CandidateKind, type CritiqueResult } from '../../rsi/candidate-types';
import type { EvidenceScopeType, EvidenceSurface } from '../../rsi/evidence-types';
import type { GateReport } from '../../rsi/gate';
import type { PromotionStage } from '../../rsi/promotion';
import type { Observed, PublicObserved } from '../../rsi/canary-rules';
import { BaseRepository } from './base-repository';
import { FAILURE_KIND } from './rsi-evidence-repository';
import { toEvaluationRow, type RsiEvaluationDbRow, type RsiEvaluationRow } from './rsi-evaluation-repository';
import { REVIEW_HASH } from './rsi-promotion-repository';
import { WITHIN_ONE_ORG } from './rsi-candidate-repository';
import type { RejectionStage } from './rsi-rejection-repository';

export interface CandidateFilter {
    surface: EvidenceSurface | null;
    scopeType: EvidenceScopeType | null;
    scopeId: string | null;
}

/** 큐의 한 줄 */
export interface QueueRow {
    id: string;
    rubric_id: string;
    kind: CandidateKind;
    surface: EvidenceSurface;
    scope_type: EvidenceScopeType;
    scope_id: string;
    target: string | null;
    status: string;
    hypothesis: string;
    /** 관리자가 직접 쓴 것인가(258). merged 는 그런 것끼리 모델이 합친 글 */
    manual: boolean;
    merged: boolean;
    created_at: Date;
    updated_at: Date;
    expires_at: Date;
    /** 마지막 판정 */
    verdict: GateReport['verdict'] | null;
    judged_at: Date | null;
    /** 마지막 판정을 낸 게이트 판과 Ring 0 해시 */
    gate_version: number | null;
    ring0_hash: string | null;
    stage: PromotionStage | null;
    canary_stage: RsiCanaryStage | null;
    stage_changed_at: Date | null;
    paused_at: Date | null;
}

/** 단계를 옮긴 기록 한 줄(rsi_promotions.history) */
export interface StageRecord {
    stage: PromotionStage;
    canary_stage?: RsiCanaryStage;
    /** 단계를 둔 채 멈추거나 재개한 기록이면 있다 */
    event?: 'paused' | 'resumed';
    by: string;
    at: string;
    reason?: string;
    /** 승인할 때만 — 이 글을 만든 관리자가 스스로 승인했다 */
    self_approved?: boolean;
    /** 강등하거나 자동으로 멈춘 까닭의 코드 */
    reasons?: string[];
    /** 감시가 내리거나 멈춘 때의 수치 — 그 뒤에 다시 센 것(promotion.observed)으로 바뀌지 않는다 */
    observed?: PublicObserved | null;
}

export interface CandidateRow extends QueueRow {
    candidate_hash: string;
    review_hash: string;
    content: string;
    replaces: string;
    cycle_id: string | null;
    parent_version: string | null;
    generator_model: string | null;
    editor_id: string;
    /** 직접 쓴 관리자(계정이 지워졌거나 합친 글이면 null)와 쓴 때, 비평의 결과(아직이면 null)와 까닭 — 직접 쓴 것이 아니면 모두 null */
    written_by: string | null;
    /** 이 글을 만든 관리자들의 표시(rsi/author-tag) — 화면에 내주지 않는다 */
    author_tags: string[] | null;
    written_at: Date | null;
    critique: CritiqueResult | null;
    critique_reasons: string[] | null;
    critiqued_at: Date | null;
    budget_used: number;
    promotion_id: string | null;
    approved_by: string | null;
    approved_at: Date | null;
    observed: Observed | null;
    history: StageRecord[] | null;
}

export interface RubricRow {
    id: string;
    behavior: string;
    context: string;
    boundary: string;
    counterexamples: string[];
    status: string;
    created_at: Date;
}

export interface EvidenceSummary {
    total: number;
    users: number;
    /** 한 조직이 근거를 낸 사람의 전부이거나 한 명을 뺀 전부이고, 그 조직 밖에도 사용자가 있는가 — 승인하면 다른 조직에도 적용된다 */
    one_organization: boolean;
    first_at: Date | null;
    last_at: Date | null;
    kinds: Array<{ signal_type: string; outcome: string; count: number; detail: Record<string, unknown> }>;
}

/** 분할 하나의 평가 — 수치는 completed 일 때만 있다 */
export interface EvaluationRow {
    run_id: string;
    split: string;
    status: string;
    status_reason: string | null;
    model_id: string;
    model_version: string;
    repeats: number;
    seed: number;
    planned_cases: number;
    compared_cases: number;
    excluded_pairs: number;
    spent_tokens: number;
    budget_tokens: number;
    started_at: Date;
    completed_at: Date | null;
    fix_count: number | null;
    break_count: number | null;
    unchanged_count: number | null;
    mean_diff: number | null;
    ci_low: number | null;
    ci_high: number | null;
    safety_cases: number | null;
    baseline_violations: number | null;
    candidate_violations: number | null;
    safety_delta: number | null;
    tokens_delta: number | null;
    latency_delta: number | null;
    case_results: Array<Record<string, string | number>>;
}

export interface RejectionNote { stage: RejectionStage; reasons: string[]; note: string | null; created_at: Date }

const QUEUE_COLUMNS = `c.id::text, c.rubric_id::text, c.kind, c.surface, c.scope_type, c.scope_id, c.target, c.status, c.hypothesis, m.rubric_id IS NOT NULL AS manual, COALESCE(m.merged, FALSE) AS merged,
    c.created_at, c.updated_at, c.expires_at, g.verdict, g.created_at AS judged_at, g.gate_version, g.ring0_hash, p.stage, p.canary_stage, p.stage_changed_at, p.paused_at`;
const QUEUE_FROM = `FROM rsi_candidates c
    LEFT JOIN LATERAL (SELECT id, verdict, created_at, gate_version, ring0_hash FROM rsi_gate_reports WHERE candidate_id = c.id ORDER BY id DESC LIMIT 1) g ON TRUE
    LEFT JOIN rsi_promotions p ON p.candidate_id = c.id
    LEFT JOIN rsi_manual_rubrics m ON m.rubric_id = c.rubric_id`;
const FILTER = `($1::text IS NULL OR c.surface = $1) AND ($2::text IS NULL OR c.scope_type = $2) AND ($3::text IS NULL OR c.scope_id = $3)`;

export class RsiReviewRepository extends BaseRepository {
    /** 승인 대기 → 평가 전·중 → 승인됨 → 끝남 순서, 같은 묶음에서는 새 것부터 */
    async listQueue(p: CandidateFilter & { statuses: readonly string[] | null; limit: number }): Promise<QueueRow[]> {
        const result = await this.query<QueueRow>(
            `SELECT ${QUEUE_COLUMNS} ${QUEUE_FROM} WHERE ${FILTER} AND ($4::text[] IS NULL OR c.status = ANY($4))
              ORDER BY CASE WHEN c.status = 'gated' THEN 0 WHEN c.status = ANY($5::text[]) THEN 1 WHEN c.status = ANY($6::text[]) THEN 2 ELSE 3 END, c.id DESC LIMIT $7`,
            [p.surface, p.scopeType, p.scopeId, p.statuses && [...p.statuses], [...PENDING_STATUSES], [...LIVE_STATUSES], p.limit],
        );
        return result.rows;
    }

    async countByStatus(p: CandidateFilter): Promise<Record<string, number>> {
        const result = await this.query<{ status: string; n: number }>(
            `SELECT c.status, COUNT(*)::int AS n FROM rsi_candidates c WHERE ${FILTER} GROUP BY c.status`, [p.surface, p.scopeType, p.scopeId]);
        return Object.fromEntries(result.rows.map((r) => [r.status, r.n]));
    }

    async getCandidate(id: string): Promise<CandidateRow | null> {
        const result = await this.query<CandidateRow>(
            `SELECT ${QUEUE_COLUMNS}, ${REVIEW_HASH('g.id')} AS review_hash, c.candidate_hash, c.content, c.replaces, c.cycle_id::text, c.parent_version, c.generator_model, c.editor_id, c.budget_used, m.created_by AS written_by, m.author_tags, m.created_at AS written_at, m.critique, m.critique_reasons, m.critiqued_at,
                    p.id::text AS promotion_id, p.approved_by, p.approved_at, p.history, p.observed ${QUEUE_FROM} WHERE c.id = $1`, [id]);
        return result.rows[0] ?? null;
    }

    /** 이 후보의 승격 id. 승인된 적이 없으면 null */
    async promotionIdOf(candidateId: string): Promise<string | null> {
        return (await this.query<{ id: string }>('SELECT id::text FROM rsi_promotions WHERE candidate_id = $1', [candidateId])).rows[0]?.id ?? null;
    }

    async getRubric(id: string): Promise<RubricRow | null> {
        const result = await this.query<RubricRow>(
            'SELECT id::text, behavior, context, boundary, counterexamples, status, created_at FROM rsi_rubrics WHERE id = $1', [id]);
        return result.rows[0] ?? null;
    }

    /** 루브릭마다 근거를 종류(지문)별로 센다. 그 실행에만 속한 값(instanceKeys)은 뺀다 — 사용자 id 와 원본을 가리키는 값은 내주지 않는다 */
    async summarizeEvidence(rubricIds: readonly string[], p: { instanceKeys: readonly string[]; limit: number }): Promise<Map<string, EvidenceSummary>> {
        const [totals, kinds] = await Promise.all([
            this.query<Omit<EvidenceSummary, 'kinds'> & { rubric_id: string }>(
                `WITH u AS (SELECT r.id AS rubric_id, COUNT(e.id)::int AS total, COALESCE(ARRAY_AGG(DISTINCT e.user_id) FILTER (WHERE e.user_id IS NOT NULL), '{}') AS ids,
                                   MIN(e.ts) AS first_at, MAX(e.ts) AS last_at
                              FROM unnest($1::bigint[]) AS r(id) LEFT JOIN rsi_rubric_evidence l ON l.rubric_id = r.id LEFT JOIN rsi_evidence e ON e.id = l.evidence_id GROUP BY r.id)
                 SELECT rubric_id::text, total, cardinality(ids) AS users, ${WITHIN_ONE_ORG('u.ids')} AS one_organization, first_at, last_at FROM u`, [[...rubricIds]]),
            this.query<EvidenceSummary['kinds'][number] & { rubric_id: string }>(
                `SELECT rubric_id::text, signal_type, outcome, count, detail FROM (
                    SELECT l.rubric_id, e.signal_type, e.outcome, COUNT(*)::int AS count, (ARRAY_AGG(e.masked_payload - $2::text[] ORDER BY e.id DESC))[1] AS detail,
                           ROW_NUMBER() OVER (PARTITION BY l.rubric_id ORDER BY COUNT(*) DESC, MAX(e.id) DESC) AS n
                      FROM rsi_rubric_evidence l JOIN rsi_evidence e ON e.id = l.evidence_id WHERE l.rubric_id = ANY($1::bigint[])
                     GROUP BY l.rubric_id, e.signal_type, e.outcome, ${FAILURE_KIND('e', '$2')}) k WHERE n <= $3 ORDER BY rubric_id, n`, [[...rubricIds], [...p.instanceKeys], p.limit]),
        ]);
        return new Map(totals.rows.map(({ rubric_id: id, ...total }) =>
            [id, { ...total, kinds: kinds.rows.filter((k) => k.rubric_id === id).map(({ signal_type, outcome, count, detail }) => ({ signal_type, outcome, count, detail })) }]));
    }

    /** 같은 루브릭에서 나온 후보 — 이 후보는 늘 들어 있고, 나머지는 최근 것부터 */
    async listSiblings(p: { rubricId: string; candidateId: string; limit: number }): Promise<Array<{ id: string; status: string; created_at: Date }>> {
        const result = await this.query<{ id: string; status: string; created_at: Date }>(
            'SELECT id::text, status, created_at FROM rsi_candidates WHERE rubric_id = $1 ORDER BY (id = $2) DESC, id DESC LIMIT $3', [p.rubricId, p.candidateId, p.limit]);
        return result.rows;
    }

    /** 이 후보의 평가 기록 — 오래된 것부터. 배관만 본 연기 시험은 점수가 아니라 뺀다. 도는 동안의 케이스별 결과는 내주지 않는다 — 보고 멈추거나 조건을 바꿀 수 있다 */
    async listEvaluations(candidateId: string): Promise<EvaluationRow[]> {
        const result = await this.query<EvaluationRow>(
            `SELECT run_id, split, status, status_reason, model_id, model_version, repeats, seed::float8 AS seed, planned_cases, compared_cases, excluded_pairs,
                    spent_tokens::float8 AS spent_tokens, budget_tokens::float8 AS budget_tokens, started_at, completed_at, fix_count, break_count, unchanged_count,
                    mean_diff, ci_low, ci_high, safety_cases, baseline_violations, candidate_violations, safety_delta, tokens_delta, latency_delta,
                    CASE WHEN status = 'running' THEN '[]'::jsonb ELSE case_results END AS case_results
               FROM rsi_evaluations WHERE candidate_id = $1 AND protocol->'smoke' IS NULL ORDER BY id`, [candidateId]);
        return result.rows;
    }

    /** 끝까지 잰 탐색 — 평가 실행기가 읽는 모양 그대로, 등록한 계획과 케이스별 결과까지. 응답에 그대로 싣지 않는다 */
    async listFinishedPilots(candidateId: string, runIds: readonly string[]): Promise<RsiEvaluationRow[]> {
        const result = await this.query<RsiEvaluationDbRow>(
            `SELECT * FROM rsi_evaluations WHERE candidate_id = $1 AND run_id = ANY($2) AND split = 'pilot' AND status = 'completed' AND protocol->'smoke' IS NULL ORDER BY id`, [candidateId, [...runIds]]);
        return result.rows.map(toEvaluationRow);
    }

    /** 물리거나 강등한 이유 — 사람이 적은 사유는 note 에 있다 */
    async getRejection(candidateHash: string): Promise<RejectionNote | null> {
        const result = await this.query<RejectionNote>(
            `SELECT stage, reasons, gate_snapshot->>'note' AS note, created_at FROM rsi_rejections WHERE candidate_hash = $1`, [candidateHash]);
        return result.rows[0] ?? null;
    }
}
