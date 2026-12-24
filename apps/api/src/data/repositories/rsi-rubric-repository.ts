/**
 * @module data/repositories/rsi-rubric-repository
 * @description `rsi_rubrics`·`rsi_rubric_evidence`(243) — 루브릭으로 묶을 실패 증거 읽기, 초안 저장, 만료 정리. 검증은 rsi/rubric 이 한다.
 */
import { RSI_EVIDENCE } from '../../config/rsi';
import type { EvidenceOutcome, EvidenceScopeType, EvidenceSignalType, EvidenceSurface } from '../../rsi/evidence-types';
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

    /** 만료된 초안과, 근거가 하나도 남지 않은 루브릭(계정 삭제로 증거가 사라진 것)을 지운다. */
    async purge(draftTtlDays: number): Promise<number> {
        const result = await this.query(
            `DELETE FROM rsi_rubrics r
              WHERE (r.status = 'draft' AND r.created_at < NOW() - make_interval(days => $1))
                 OR NOT EXISTS (SELECT 1 FROM rsi_rubric_evidence l WHERE l.rubric_id = r.id)`,
            [draftTtlDays],
        );
        return result.rowCount ?? 0;
    }
}
