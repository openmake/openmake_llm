/**
 * @module data/repositories/rsi-rubric-repository
 * @description `rsi_rubrics`·`rsi_rubric_evidence`(243) — 루브릭으로 묶을 실패 증거 읽기, 초안 저장, 만료 정리. 검증은 rsi/rubric 이 한다.
 */
import { RSI_EVIDENCE, type RsiCanaryStage } from '../../config/rsi';
import { PENDING_STATUSES } from '../../rsi/candidate-types';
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
     * 후보로 이어지지 않은 채 보존 일수가 지난 루브릭과, 근거가 하나도 남지 않은 루브릭(계정 삭제나 수집 끄기로 증거가 사라진 것)을 지운다. 후보도 함께 지워진다.
     * 승인된 적이 있는 지침의 루브릭은 지우지 않고 retired 로 둔다 — 지우면 승인·판정·강등의 기록까지 사라진다. 적용 중인 것은 부르는 쪽(rsi/retention)이 먼저 내린다.
     * retired 는 내용의 해시를 놓아준다: 같은 실패가 다시 모이면 새 루브릭이 될 수 있다.
     */
    async purge(retentionDays: number): Promise<number> {
        const unsupported = 'NOT EXISTS (SELECT 1 FROM rsi_rubric_evidence l WHERE l.rubric_id = r.id)';
        const promoted = 'EXISTS (SELECT 1 FROM rsi_candidates c JOIN rsi_promotions p ON p.candidate_id = c.id WHERE c.rubric_id = r.id)';
        const result = await this.query(
            `DELETE FROM rsi_rubrics r
              WHERE (r.created_at < NOW() - make_interval(days => $1) AND NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = r.id))
                 OR (${unsupported} AND NOT ${promoted})`, [retentionDays]);
        await this.query(
            `UPDATE rsi_rubrics r SET status = 'retired', updated_at = NOW(), content_hash = encode(sha256(convert_to(r.content_hash || ':' || r.id, 'UTF8')), 'hex')
              WHERE r.status <> 'retired' AND ${unsupported} AND ${promoted}
                AND NOT EXISTS (SELECT 1 FROM rsi_candidates c JOIN rsi_promotions p ON p.candidate_id = c.id WHERE c.rubric_id = r.id AND p.stage <> 'demoted')`);
        // 남은 루브릭에 딸린, 승인되지 않은 채 근거를 잃은 후보
        await this.query(
            `DELETE FROM rsi_candidates c USING rsi_rubrics r WHERE r.id = c.rubric_id AND c.status = ANY($1::text[]) AND ${unsupported}
                AND NOT EXISTS (SELECT 1 FROM rsi_promotions p WHERE p.candidate_id = c.id)`, [[...PENDING_STATUSES]]);
        return result.rowCount ?? 0;
    }
}
