/**
 * @module data/repositories/rsi-rubric-repository
 * @description `rsi_rubrics`·`rsi_rubric_evidence`(243) — 루브릭으로 묶을 실패 증거 읽기, 초안 저장, 만료 정리. 검증은 rsi/rubric 이 한다.
 */
import { RSI_EVIDENCE } from '../../config/rsi';
import { PENDING_STATUSES } from '../../rsi/candidate-types';
import type { EvidenceOutcome, EvidenceScopeType, EvidenceSignalType, EvidenceSurface } from '../../rsi/evidence-types';
import { BaseRepository } from './base-repository';
import { FAILURE_KIND } from './rsi-evidence-repository';
import { SUPPORTED } from './rsi-promotion-repository';

/** 같은 범위에서 되풀이된 실패의 한 종류(같은 지문) */
export interface FailureKindRow {
    surface: EvidenceSurface;
    scope_type: EvidenceScopeType;
    scope_id: string;
    /** 이 범위가 그 표면에서 몇 번째 차례인가(1부터) */
    place: number;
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
    /** 관리자가 직접 쓴 후보의 것인가(258) */
    manual: boolean;
    merged: boolean;
}

export class RsiRubricRepository extends BaseRepository {
    /**
     * 아직 루브릭의 근거가 되지 않은 실패 증거를 범위·지문별로 묶는다. 횟수(count)는 클라이언트 값일 수 있어 범위를 자른다.
     * 저장소 범위의 실패는 그 에이전트의 것으로 묶는다 — 저장소의 해시는 클라이언트마다 달라 지침의 범위가 될 수 없다. 에이전트를 모르는 것(하위 에이전트)은 뺀다.
     * 근거로 남길 증거는 사용자마다 돌아가며 고른다 — 한 사람이 많이 겪었어도 다른 사람의 것이 함께 남아야 여러 명의 실패로 인정된다.
     * 차례는 표면마다 따로 매긴다 — minUsers 명 이상이 겪은 범위가 먼저, 그다음 많이 난 순서. 범위 안의 종류도 같은 차례다. 한 표면이나 한 사용자의 실패가 많아도 나머지를 밀어내지 못한다.
     */
    async listFailureKinds(p: {
        surfaces: readonly string[]; lookbackDays: number; minOccurrences: number; minUsers: number; scopesPerSurface: number; kindsPerScope: number; evidencePerKind: number;
    }): Promise<FailureKindRow[]> {
        const result = await this.query<Omit<FailureKindRow, 'occurrences'> & { occurrences: string }>(
            `WITH scoped AS (
                SELECT id, user_id, surface, signal_type, outcome, masked_payload, recorded_at, ${FAILURE_KIND('r', '$3')} AS hash,
                       CASE scope_type WHEN 'repo' THEN 'agent' ELSE scope_type END AS scope_type,
                       CASE scope_type WHEN 'repo' THEN agent_id ELSE scope_id END AS scope_id
                  FROM rsi_evidence r WHERE scope_type <> 'repo' OR agent_id IS NOT NULL
             ), failures AS (
                SELECT id, user_id, surface, scope_type, scope_id, signal_type, outcome, hash, masked_payload,
                       ROW_NUMBER() OVER (PARTITION BY surface, scope_type, scope_id, signal_type, outcome, hash, user_id ORDER BY id DESC) AS nth,
                       CASE WHEN jsonb_typeof(masked_payload->'count') = 'number' THEN LEAST(GREATEST((masked_payload->>'count')::numeric, 1), 100) ELSE 1 END AS times
                  FROM scoped e
                 WHERE outcome IN ('failure', 'timeout', 'denied') AND surface = ANY($4::text[]) AND recorded_at > NOW() - make_interval(days => $1)
                   AND NOT EXISTS (SELECT 1 FROM rsi_rubric_evidence l WHERE l.evidence_id = e.id)
             ), scopes AS (
                SELECT surface, scope_type, scope_id,
                       ROW_NUMBER() OVER (PARTITION BY surface ORDER BY COUNT(DISTINCT user_id) >= $5 DESC, SUM(times) DESC, MAX(id) DESC)::int AS place
                  FROM failures GROUP BY surface, scope_type, scope_id HAVING SUM(times) >= $6
             ), kinds AS (
                SELECT f.surface, f.scope_type, f.scope_id, s.place, f.signal_type, f.outcome, SUM(f.times)::int::text AS occurrences,
                       (ARRAY_AGG(f.masked_payload - $3::text[] ORDER BY f.id DESC))[1] AS payload,
                       ((ARRAY_AGG(f.id ORDER BY f.nth, f.id DESC))[1:$2::int])::text[] AS evidence_ids,
                       ROW_NUMBER() OVER (PARTITION BY f.surface, f.scope_type, f.scope_id ORDER BY COUNT(DISTINCT f.user_id) >= $5 DESC, SUM(f.times) DESC, MAX(f.id) DESC) AS turn
                  FROM failures f JOIN scopes s USING (surface, scope_type, scope_id) WHERE s.place <= $7
                 GROUP BY f.surface, f.scope_type, f.scope_id, s.place, f.signal_type, f.outcome, f.hash
             )
             SELECT surface, scope_type, scope_id, place, signal_type, outcome, occurrences, payload, evidence_ids FROM kinds WHERE turn <= $8 ORDER BY place, surface, turn`,
            [p.lookbackDays, p.evidencePerKind, [...RSI_EVIDENCE.INSTANCE_KEYS], [...p.surfaces], p.minUsers, p.minOccurrences, p.scopesPerSurface, p.kindsPerScope],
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
                    EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = r.id) AS has_candidate,
                    EXISTS (SELECT 1 FROM rsi_manual_rubrics m WHERE m.rubric_id = r.id) AS manual, EXISTS (SELECT 1 FROM rsi_manual_rubrics m WHERE m.rubric_id = r.id AND m.merged) AS merged
               FROM rsi_rubrics r
               LEFT JOIN rsi_rubric_evidence l ON l.rubric_id = r.id
               LEFT JOIN rsi_evidence e ON e.id = l.evidence_id
              WHERE $1::text IS NULL OR r.status = $1
              GROUP BY r.id ORDER BY r.created_at DESC, r.id DESC LIMIT $2`,
            [p.status, p.limit],
        );
        return result.rows;
    }

    /**
     * 관리자가 루브릭을 고르거나 물린다. 후보가 되기 전에는 마음을 바꿀 수 있다.
     *
     * `from` 은 관리자가 화면에서 본 상태다. 그사이 바뀌었으면(changed) 바꾸지 않는다 — 화면이 응답을 기다리다 잠금을 푼 뒤 보낸
     * 결정이, 늦게 닿은 앞의 결정을 모르고 뒤집지 않게. 이미 그 결정이면 쓰지 않고 그렇다고만 알린다(unchanged, 다시 보낸 요청).
     */
    async review(id: string, status: 'accepted' | 'rejected', from?: RubricListRow['status']): Promise<'updated' | 'unchanged' | 'changed' | 'has_candidate' | 'not_found'> {
        const updated = await this.query(
            `UPDATE rsi_rubrics r SET status = $2, updated_at = NOW()
              WHERE r.id = $1 AND r.status NOT IN ('retired', $2) AND ($3::text IS NULL OR r.status = $3)
                AND NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = r.id)`,
            [id, status, from ?? null],
        );
        if ((updated.rowCount ?? 0) > 0) return 'updated';
        const { rows } = await this.query<{ status: string; has_candidate: boolean }>(
            'SELECT r.status, EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = r.id) AS has_candidate FROM rsi_rubrics r WHERE r.id = $1', [id]);
        if (rows.length === 0) return 'not_found';
        if (rows[0].status === status) return 'unchanged';
        return rows[0].has_candidate ? 'has_candidate' : 'changed';
    }

    /**
     * 후보로 이어지지 않은 채 보존 일수가 지난 루브릭과, 근거가 하나도 남지 않은 루브릭(계정 삭제나 수집 끄기로 증거가 사라진 것)을 지운다. 후보도 함께 지워진다.
     * 관리자가 직접 쓴 것은 근거가 없다고 지우지 않는다. 승인되지 않은 채 끝난 것(물림·만료)만 끝난 뒤 같은 보존 일수가 지나면 지운다.
     * 승인된 적이 있는 지침의 루브릭은 지우지 않고 retired 로 둔다 — 지우면 승인·판정·강등의 기록까지 사라진다. 적용 중인 것은 부르는 쪽(rsi/retention)이 먼저 내린다.
     * retired 는 내용의 해시를 놓아준다: 같은 실패가 다시 모이면 새 루브릭이 될 수 있다.
     */
    async purge(retentionDays: number): Promise<number> {
        const unsupported = `NOT ${SUPPORTED('r.id')}`;
        const promoted = 'EXISTS (SELECT 1 FROM rsi_candidates c JOIN rsi_promotions p ON p.candidate_id = c.id WHERE c.rubric_id = r.id)';
        const result = await this.query(
            `DELETE FROM rsi_rubrics r
              WHERE (r.created_at < NOW() - make_interval(days => $1) AND NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = r.id))
                 OR (${unsupported} AND NOT ${promoted})
                 OR (EXISTS (SELECT 1 FROM rsi_manual_rubrics m WHERE m.rubric_id = r.id) AND NOT ${promoted}
                     AND NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = r.id AND (c.status = ANY($2::text[]) OR c.updated_at >= NOW() - make_interval(days => $1))))`,
            [retentionDays, [...PENDING_STATUSES]]);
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
