/**
 * @module data/repositories/rsi-candidate-repository
 * @description `rsi_candidates`(246) — 후보로 옮길 루브릭 읽기, 후보 저장, 만료. 검증은 rsi/proposer 가 한다.
 */
import { LIVE_STATUSES, PENDING_STATUSES, type CandidateKind, type CandidateRecord } from '../../rsi/candidate-types';
import type { EvidenceScopeType, EvidenceSurface } from '../../rsi/evidence-types';
import { BaseRepository } from './base-repository';

/** 후보로 옮길 수 있는 루브릭 */
export interface ProposableRubric {
    id: string;
    surface: EvidenceSurface;
    scope_type: EvidenceScopeType;
    scope_id: string;
    behavior: string;
    context: string;
    boundary: string;
    counterexamples: string[];
    /** 근거 증거에 나온 도구 이름 — 식별자 모양인 것만 */
    tools: string[];
    /** 같은 표면·범위에서 대기 중이거나 적용 중인 후보 수 */
    open_in_scope: number;
}

/** 새 후보와 견줄 글 */
export interface NearbyGuidance {
    /** 무엇인지 가리키는 이름 — `candidate:<id>` 또는 `f2:<id>` */
    ref: string;
    content: string;
    /** 지금 쓰고 있거나 대기 중인가. 물렸거나 강등된 것은 거짓 */
    in_force: boolean;
}

/** 게이트가 판정할 후보 */
export interface JudgedCandidate {
    id: string;
    rubricId: string;
    parentVersion: string | null;
    candidateHash: string;
    kind: CandidateKind;
    surface: EvidenceSurface;
    scopeType: EvidenceScopeType;
    scopeId: string;
    replaces: string;
    content: string;
    hypothesis: string;
    status: string;
    evidenceCount: number;
}

/** 한 조직이 이 사용자들의 전부이거나 한 명을 뺀 전부이고, 그 조직 밖의 사용자가 이 설치에 있는가. 한 명까지 봐 주면 바깥 사람 하나가 섞인 것만으로 그 조직의 말이 새어 나간다 */
export const WITHIN_ONE_ORG = (userIds: string): string => `EXISTS (
    SELECT 1 FROM organization_members m WHERE m.user_id = ANY(${userIds}) GROUP BY m.org_id
    HAVING COUNT(*) >= cardinality(${userIds}) - 1
       AND EXISTS (SELECT 1 FROM users u WHERE NOT EXISTS (SELECT 1 FROM organization_members o WHERE o.org_id = m.org_id AND o.user_id = u.id)))`;

/** 만료로 닫는 후보가 내놓는 해시 — 물린 것이 아니므로 같은 제안이 다시 들어올 수 있어야 한다(candidate_hash 는 하나뿐이다). 후보의 기록은 그대로 남는다 */
export const RELEASED_HASH = `encode(sha256(convert_to(rsi_candidates.candidate_hash || ':' || rsi_candidates.id, 'UTF8')), 'hex')`;

export class RsiCandidateRepository extends BaseRepository {
    /**
     * 아직 후보가 없는 루브릭 — 관리자가 고른 것이 먼저, 그다음은 근거가 많은 순서.
     * 관리자가 고르지 않은 초안은 근거를 낸 사용자가 minUsers 명 이상이고, 한 조직이 그들의 거의 전부가 아닐 때만 나온다(WITHIN_ONE_ORG) —
     * 한 조직 안에서만 쓰는 말이 다른 조직의 지침이 되지 않게. 모든 사용자가 그 조직에 속한 설치라면 새어 나갈 곳이 없으므로 막지 않는다.
     * 조직이 하나뿐인데 조직 밖의 계정(처음 만든 관리자 등)이 있는 설치는 allowSingleOrg 로 이 조건을 끈다.
     * 제안에 maxAttempts 번 실패한 것은 나오지 않는다.
     */
    async listProposable(p: { surfaces: readonly string[]; minUsers: number; allowSingleOrg: boolean; maxAttempts: number; limit: number }): Promise<ProposableRubric[]> {
        const result = await this.query<ProposableRubric>(
            `WITH ready AS (
             SELECT r.id, r.status, r.surface, r.scope_type, r.scope_id, r.behavior, r.context, r.boundary, r.counterexamples,
                    COALESCE(ARRAY_AGG(DISTINCT e.masked_payload->>'tool')
                             FILTER (WHERE e.masked_payload->>'tool' ~ '^[A-Za-z0-9_.:-]{1,64}$'), '{}') AS tools,
                    COALESCE(ARRAY_AGG(DISTINCT e.user_id) FILTER (WHERE e.user_id IS NOT NULL), '{}') AS user_ids, COUNT(*) AS evidence,
                    (SELECT COUNT(*)::int FROM rsi_candidates c
                      WHERE c.surface = r.surface AND c.scope_type = r.scope_type AND c.scope_id = r.scope_id AND c.status = ANY($5::text[])) AS open_in_scope
               FROM rsi_rubrics r
               JOIN rsi_rubric_evidence l ON l.rubric_id = r.id
               JOIN rsi_evidence e ON e.id = l.evidence_id
              WHERE r.status IN ('draft', 'accepted') AND r.surface = ANY($1::text[])
                AND NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = r.id)
                AND (SELECT COUNT(*) FROM rsi_cycles y WHERE y.result->'failed_rubrics' ? r.id::text) < $3
              GROUP BY r.id)
             SELECT id::text, surface, scope_type, scope_id, behavior, context, boundary, counterexamples, tools, open_in_scope FROM ready
              WHERE status = 'accepted' OR (cardinality(user_ids) >= $2 AND ($6::boolean OR NOT ${WITHIN_ONE_ORG('user_ids')}))
              ORDER BY (status = 'accepted') DESC, evidence DESC, id LIMIT $4`,
            [[...p.surfaces], p.minUsers, p.maxAttempts, p.limit, [...PENDING_STATUSES, ...LIVE_STATUSES], p.allowSingleOrg],
        );
        return result.rows;
    }

    /**
     * 같은 표면·범위의 후보와, 에이전트 범위면 승인된 옛 F2 지침. 만료된 후보는 뺀다 — 다시 제안해도 된다.
     * 읽지 못하면 던진다 — 견주지 못한 후보를 겹치지 않는 것으로 보지 않는다.
     */
    async listNearby(p: { surface: EvidenceSurface; scopeType: EvidenceScopeType; scopeId: string; limit: number }): Promise<NearbyGuidance[]> {
        const result = await this.query<NearbyGuidance>(
            `(SELECT 'candidate:' || id AS ref, content, status = ANY($4::text[]) AS in_force
                FROM rsi_candidates WHERE surface = $1 AND scope_type = $2 AND scope_id = $3 AND status <> 'expired'
               ORDER BY (status = ANY($4::text[])) DESC, id DESC LIMIT $5)
             UNION ALL
             (SELECT 'f2:' || id, suggestion, TRUE FROM agent_prompt_suggestions
               WHERE $2 = 'agent' AND agent_id = $3 AND status = 'approved' ORDER BY created_at DESC LIMIT $5)`,
            [p.surface, p.scopeType, p.scopeId, [...PENDING_STATUSES, ...LIVE_STATUSES], p.limit],
        );
        return result.rows;
    }

    async getForGate(id: string): Promise<JudgedCandidate | null> {
        const result = await this.query<JudgedCandidate>(
            `SELECT id::text, rubric_id::text AS "rubricId", parent_version AS "parentVersion", candidate_hash AS "candidateHash", kind, surface, scope_type AS "scopeType", scope_id AS "scopeId",
                    replaces, content, hypothesis, status,
                    (SELECT COUNT(*)::int FROM rsi_rubric_evidence l WHERE l.rubric_id = c.rubric_id) AS "evidenceCount"
               FROM rsi_candidates c WHERE id = $1`,
            [id],
        );
        return result.rows[0] ?? null;
    }

    /** 결정한 뒤의 상태와 승격 단계 */
    async currentStep(id: string): Promise<{ status: string; step: string | null }> {
        const result = await this.query<{ status: string; step: string | null }>(
            `SELECT c.status, CASE WHEN p.canary_stage IS NULL THEN p.stage ELSE p.stage || ':' || p.canary_stage END AS step
               FROM rsi_candidates c LEFT JOIN rsi_promotions p ON p.candidate_id = c.id WHERE c.id = $1`, [id]);
        const row = result.rows[0];
        if (!row) throw new Error(`후보 ${id} 이(가) 사라졌습니다`);
        return row;
    }

    /** 아직 결정되지 않은 후보 수 */
    async countPending(): Promise<number> {
        const result = await this.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM rsi_candidates WHERE status = ANY($1::text[])', [[...PENDING_STATUSES]]);
        return result.rows[0]?.n ?? 0;
    }

    /** 후보를 초안으로 넣는다. 같은 범위의 같은 제안이 이미 있으면(물린 것도) null — 만료로 닫힌 것은 세지 않는다. */
    async insert(c: CandidateRecord, ttlDays: number): Promise<string | null> {
        const result = await this.query<{ id: string }>(
            `INSERT INTO rsi_candidates (rubric_id, cycle_id, kind, surface, scope_type, scope_id, target, parent_version, replaces, content,
                                         hypothesis, editor_id, generator_model, budget_used, candidate_hash, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW() + make_interval(days => $16))
             ON CONFLICT (candidate_hash) DO NOTHING RETURNING id::text`,
            [c.rubricId, c.cycleId, c.kind, c.surface, c.scopeType, c.scopeId, c.target, c.parentVersion, c.replaces, c.content,
                c.hypothesis, c.editorId, c.generatorModel, c.budgetUsed, c.candidateHash, ttlDays],
        );
        return result.rows[0]?.id ?? null;
    }

    /** 관리자가 결정 전 후보를 물린다 — 상태와 거부 원장을 한 문장으로 바꾼다. 이미 결정됐거나 없으면 false. */
    async reject(id: string, note: string): Promise<boolean> {
        const result = await this.query(
            `WITH c AS (
                UPDATE rsi_candidates SET status = 'rejected', updated_at = NOW() WHERE id = $1 AND status = ANY($2::text[])
                RETURNING id, candidate_hash, rubric_id, kind, surface, scope_type, scope_id
             ), ledger AS (
                INSERT INTO rsi_rejections (candidate_hash, stage, reasons, rubric_id, kind, surface, scope_type, scope_id, gate_snapshot)
                SELECT candidate_hash, 'admin', ARRAY['rejected'], rubric_id, kind, surface, scope_type, scope_id, jsonb_build_object('note', $3::text) FROM c
                ON CONFLICT (candidate_hash) DO NOTHING)
             SELECT id FROM c`,
            [id, [...PENDING_STATUSES], note],
        );
        return result.rows.length > 0;
    }

    /** 만료일이 지난 결정 전 후보를 닫고(승인된 것은 rsi/expiry 가 정한다), 끝난 지 retentionDays 가 지난 후보를 지운다. 같은 글을 다시 재는 후보가 있으면 그것이 지워진 뒤에 지운다. */
    async expire(retentionDays: number): Promise<{ expired: number; purged: number }> {
        const expired = await this.query(
            `UPDATE rsi_candidates SET status = 'expired', candidate_hash = ${RELEASED_HASH}, updated_at = NOW() WHERE status = ANY($1::text[]) AND expires_at <= NOW()`,
            [[...PENDING_STATUSES]],
        );
        const purged = await this.query(
            `DELETE FROM rsi_candidates WHERE status IN ('expired', 'rejected', 'demoted') AND updated_at < NOW() - make_interval(days => $1)
              AND NOT EXISTS (SELECT 1 FROM rsi_promotions p WHERE p.candidate_id = rsi_candidates.id)
              AND NOT EXISTS (SELECT 1 FROM rsi_gate_reports g JOIN rsi_candidates n ON n.id::text = g.report #>> '{remeasured,candidate_id}' WHERE g.candidate_id = rsi_candidates.id)`,
            [retentionDays],
        );
        // 승인된 적이 있는 후보는 기록으로 남으므로, 끝난 지 오래되면 붙들고 있던 증거만 놓아준다 — 놓아준 증거는 보존 일수가 지났으면 이어지는 정리가 지운다
        await this.query(
            `DELETE FROM rsi_rubric_evidence l
              WHERE EXISTS (SELECT 1 FROM rsi_candidates c JOIN rsi_promotions p ON p.candidate_id = c.id WHERE c.rubric_id = l.rubric_id)
                AND NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.rubric_id = l.rubric_id
                                 AND (c.status NOT IN ('expired', 'rejected', 'demoted') OR c.updated_at >= NOW() - make_interval(days => $1)))`,
            [retentionDays],
        );
        return { expired: expired.rowCount ?? 0, purged: purged.rowCount ?? 0 };
    }
}
