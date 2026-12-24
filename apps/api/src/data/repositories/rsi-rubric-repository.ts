/**
 * @module data/repositories/rsi-rubric-repository
 * @description `rsi_rubrics`·`rsi_rubric_evidence`(243) — 루브릭으로 묶을 실패 증거 읽기, 초안 저장, 만료 정리. 검증은 rsi/rubric 이 한다.
 */
import { RSI_EVIDENCE, type RsiCanaryStage } from '../../config/rsi';
import { LIVE_STATUSES } from '../../rsi/candidate-types';
import type { EvidenceOutcome, EvidenceScopeType, EvidenceSignalType, EvidenceSurface } from '../../rsi/evidence-types';
import type { PromotionStage } from '../../rsi/promotion';
import { BaseRepository } from './base-repository';

/** 같은 범위에서 되풀이된 실패의 한 종류(같은 지문) */
export interface FailureKindRow {
    surface: EvidenceSurface;
    scope_type: EvidenceScopeType;
    scope_id: string;
    signal_type: EvidenceSignalType;
    outcome: EvidenceOutcome;
    occurrences: number;
    payload: Record<string, unknown>;
    evidence_ids: string[];
}

export interface RubricRecord {
    surface: EvidenceSurface;
    scopeType: EvidenceScopeType;
    scopeId: string;
    behavior: string;
    context: string;
    boundary: string;
    counterexamples: string[];
    evidenceIds: string[];
    contentHash: string;
    generatorModel: string | null;
}

export interface RubricListRow {
    id: string;
    surface: EvidenceSurface;
    scope_type: EvidenceScopeType;
    scope_id: string;
    behavior: string;
    context: string;
    boundary: string;
    counterexamples: string[];
    status: 'draft' | 'accepted' | 'rejected' | 'retired';
    created_at: Date;
    evidence: number;
    users: number;
    has_candidate: boolean;
}

/** 근거가 모두 사라져 루브릭과 함께 지워진 승격 — 승인됐거나 적용 중이던 것 */
export interface LostPromotion {
    id: string;
    candidate_id: string;
    candidate_hash: string;
    kind: string;
    surface: string;
    scope_type: string;
    scope_id: string;
    stage: PromotionStage;
    canary_stage: RsiCanaryStage | null;
}

export class RsiRubricRepository extends BaseRepository {
    /** 아직 루브릭의 근거가 되지 않은 실패 증거를 범위·지문별로 묶는다 — 많이 난 순서. 횟수(count)는 클라이언트 값일 수 있어 범위를 자른다. */
    async listFailureKinds(p: { lookbackDays: number; evidencePerKind: number; limit: number }): Promise<FailureKindRow[]> {
        const result = await this.query<Omit<FailureKindRow, 'occurrences'> & { occurrences: string }>(
            `SELECT surface, scope_type, scope_id, signal_type, outcome,
                    SUM(CASE WHEN jsonb_typeof(masked_payload->'count') = 'number'
                             THEN LEAST(GREATEST((masked_payload->>'count')::numeric, 1), 100) ELSE 1 END)::int::text AS occurrences,
                    (ARRAY_AGG(masked_payload - $4::text[] ORDER BY id DESC))[1] AS payload,
                    ((ARRAY_AGG(id ORDER BY id DESC))[1:$2::int])::text[] AS evidence_ids
               FROM rsi_evidence e
              WHERE outcome IN ('failure', 'timeout', 'denied') AND recorded_at > NOW() - make_interval(days => $1)
                AND NOT EXISTS (SELECT 1 FROM rsi_rubric_evidence l WHERE l.evidence_id = e.id)
              GROUP BY surface, scope_type, scope_id, signal_type, outcome, hash
              ORDER BY COUNT(*) DESC, MAX(id) DESC LIMIT $3`,
            [p.lookbackDays, p.evidencePerKind, p.limit, [...RSI_EVIDENCE.INSTANCE_KEYS]],
        );
        return result.rows.map((r) => ({ ...r, occurrences: Number(r.occurrences) }));
    }

    /**
     * 초안과 근거 링크를 한 문장으로 넣는다 — 근거 없이 루브릭만 남는 일이 없다. 그사이 사라진 증거가 있으면 외래 키 위반으로 전체가 실패한다.
     * 같은 내용이 이미 있으면 null.
     */
    async insertDraft(r: RubricRecord): Promise<string | null> {
        if (r.evidenceIds.length === 0) throw new Error('근거 없는 루브릭은 저장할 수 없습니다');
        const result = await this.query<{ rubric_id: string }>(
            `WITH r AS (
                INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, generator_model, content_hash)
                VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8, $9)
                ON CONFLICT (content_hash) DO NOTHING RETURNING id)
             INSERT INTO rsi_rubric_evidence (rubric_id, evidence_id)
             SELECT r.id, e FROM r CROSS JOIN unnest($10::bigint[]) AS e RETURNING rubric_id::text`,
            [r.surface, r.scopeType, r.scopeId, r.behavior, r.context, r.boundary, r.counterexamples, r.generatorModel, r.contentHash, r.evidenceIds],
        );
        return result.rows[0]?.rubric_id ?? null;
    }

    /** 관리자 화면의 목록 — 근거는 건수와 사용자 수만 준다. */
    async list(p: { status: string | null; limit: number }): Promise<RubricListRow[]> {
        const result = await this.query<RubricListRow>(
            `SELECT r.id::text, r.surface, r.scope_type, r.scope_id, r.behavior, r.context, r.boundary, r.counterexamples, r.status, r.created_at,
                    COUNT(l.evidence_id)::int AS evidence, COUNT(DISTINCT e.user_id)::int AS users,
                    EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = r.id) AS has_candidate
               FROM rsi_rubrics r
               LEFT JOIN rsi_rubric_evidence l ON l.rubric_id = r.id
               LEFT JOIN rsi_evidence e ON e.id = l.evidence_id
              WHERE $1::text IS NULL OR r.status = $1
              GROUP BY r.id ORDER BY r.created_at DESC, r.id DESC LIMIT $2`,
            [p.status, p.limit],
        );
        return result.rows;
    }

    /** 관리자가 초안을 고르거나 물린다. 이미 후보가 된 루브릭은 바꾸지 않는다(conflict). */
    async review(id: string, status: 'accepted' | 'rejected'): Promise<'updated' | 'conflict' | 'not_found'> {
        const updated = await this.query(
            `UPDATE rsi_rubrics r SET status = $2, updated_at = NOW()
              WHERE r.id = $1 AND r.status <> 'retired' AND NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = r.id)`,
            [id, status],
        );
        if ((updated.rowCount ?? 0) > 0) return 'updated';
        return (await this.query('SELECT 1 FROM rsi_rubrics WHERE id = $1', [id])).rows.length > 0 ? 'conflict' : 'not_found';
    }

    /**
     * 후보로 이어지지 않은 채 보존 일수가 지난 루브릭과, 근거가 하나도 남지 않은 루브릭(계정 삭제나 수집 끄기로 증거가 사라진 것)을 지운다.
     * 루브릭이 지워지면 후보와 승격도 함께 지워진다. 그때 사라지는 승격을 같은 문장에서 읽어 돌려준다 — 부르는 쪽이 기록을 남긴다.
     */
    async purge(retentionDays: number): Promise<{ purged: number; lost: LostPromotion[] }> {
        const result = await this.query<{ purged: number; lost: LostPromotion[] }>(
            `WITH gone AS (
                DELETE FROM rsi_rubrics r
                 WHERE (r.created_at < NOW() - make_interval(days => $1) AND NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = r.id))
                    OR NOT EXISTS (SELECT 1 FROM rsi_rubric_evidence l WHERE l.rubric_id = r.id)
             RETURNING r.id),
             lost AS (
                SELECT p.id::text, c.id::text AS candidate_id, c.candidate_hash, c.kind, c.surface, c.scope_type, c.scope_id, p.stage, p.canary_stage
                  FROM gone JOIN rsi_candidates c ON c.rubric_id = gone.id JOIN rsi_promotions p ON p.candidate_id = c.id WHERE p.stage = ANY($2::text[]))
             SELECT (SELECT COUNT(*)::int FROM gone) AS purged, COALESCE((SELECT jsonb_agg(lost ORDER BY lost.id) FROM lost), '[]') AS lost`,
            [retentionDays, [...LIVE_STATUSES]],
        );
        return result.rows[0];
    }
}
