/**
 * @module data/repositories/rsi-suggestion-repository
 * @description `rsi_suggestions`(255) — 쌓인 지침의 정리 제안과 관리자의 결정. 무엇을 제안할지는 rsi/sleep 이, 결정의 효과는 rsi/suggestion 이 정한다.
 * 받아들이는 것을 관리자만 할 수 있게 막는 SQL 이 여기 있고, 게이트가 "합친 것의 원본" 을 여기서 읽으므로 Ring 0 에 고정한다.
 */
import type { EvidenceScopeType, EvidenceSurface } from '../../rsi/evidence-types';
import type { GuidanceSuggestionKind, LiveGuidance, SuggestionKind, SuggestionReason, SuggestionStatus } from '../../rsi/sleep-rules';
import { BaseRepository } from './base-repository';
import { IS_ADMIN } from './rsi-promotion-repository';

/** 합친 글 — 받아들이면 이대로 새 후보가 된다 */
export interface MergeDraft { content: string; hypothesis: string; editor_id: string; generator_model: string; budget_used: number; candidate_hash: string }

/** 이슈 초안 — 사람이 이슈 관리 도구에 옮길 글. 서버는 어디에도 보내지 않는다 */
export interface IssueDraft { title: string; body: string; generator_model: string }

/** 받아들인 은퇴·충돌이 내린 후보 — 대상이 나중에 모두 닫히면 상태로는 어느 쪽을 내렸는지 알 수 없다 */
export interface RetiredDetail { retired_candidate_id: string }

export interface NewIssue {
    rubricId: string;
    surface: EvidenceSurface;
    scope: { type: EvidenceScopeType; id: string };
    reasons: readonly SuggestionReason[];
    detail: IssueDraft;
    fingerprint: string;
}

export interface NewSuggestion {
    kind: GuidanceSuggestionKind;
    surface: EvidenceSurface;
    /** 구성원이 여러 범위에 걸치면 null */
    scope: { type: EvidenceScopeType; id: string } | null;
    memberIds: readonly string[];
    reasons: readonly SuggestionReason[];
    detail?: MergeDraft;
    fingerprint: string;
}

/** 합친 후보의 루브릭 — 원본 루브릭들을 이어 붙인 것 */
export interface MergedRubric { behavior: string; context: string; boundary: string; counterexamples: string[] }

export interface SuggestionMember {
    candidate_id: string;
    kind: string;
    scope_type: string;
    scope_id: string;
    target: string | null;
    content: string;
    status: string;
    promotion_id: string | null;
}

export interface SuggestionRow {
    id: string;
    kind: SuggestionKind;
    surface: EvidenceSurface;
    scope_type: EvidenceScopeType | null;
    scope_id: string | null;
    member_ids: string[];
    /** 이슈 초안의 근거 루브릭 */
    rubric_id: string | null;
    reasons: SuggestionReason[];
    /** 열려 있는 합치기의 글, 물리지 않은 이슈의 초안, 받아들인 은퇴·충돌이 내린 후보 */
    detail: Partial<MergeDraft> | IssueDraft | RetiredDetail;
    status: SuggestionStatus;
    decided_by: string | null;
    decided_at: Date | null;
    note: string | null;
    result_candidate_id: string | null;
    created_at: Date;
    members: SuggestionMember[];
}

const APPLIED = `('canary', 'active')`;
/** 대상이 모두 아직 적용 중인가 */
const MEMBERS_LIVE = `NOT EXISTS (SELECT 1 FROM unnest(s.member_ids) AS m(id) WHERE NOT EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.id = m.id AND c.status IN ${APPLIED}))`;

const COLUMNS = `s.id::text, s.kind, s.surface, s.scope_type, s.scope_id, s.member_ids::text[] AS member_ids, s.rubric_id::text, s.reasons, s.detail, s.status, s.decided_by, s.decided_at, s.note,
    s.result_candidate_id::text, s.created_at,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('candidate_id', c.id::text, 'kind', c.kind, 'scope_type', c.scope_type, 'scope_id', c.scope_id, 'target', c.target, 'content', c.content,
                               'status', c.status, 'promotion_id', p.id::text) ORDER BY c.id)
                FROM rsi_candidates c LEFT JOIN rsi_promotions p ON p.candidate_id = c.id WHERE c.id = ANY(s.member_ids)), '[]') AS members`;

export class RsiSuggestionRepository extends BaseRepository {
    /** 그 표면에 적용 중인 지침과, 같은 표면에서 마지막으로 실린 때, 이것을 합쳐 만든 지침의 단계. 먼저 승인된 것부터 */
    async listLive(p: { surfaces: readonly EvidenceSurface[]; idleDays: number; limit: number }): Promise<LiveGuidance[]> {
        const result = await this.query<LiveGuidance>(
            `WITH used AS (
                SELECT e.surface, g.id, MAX(e.ts) AS last_used_at FROM rsi_evidence e CROSS JOIN LATERAL jsonb_array_elements_text(e.masked_payload->'guidance_ids') AS g(id)
                 WHERE e.masked_payload ? 'guidance_ids' AND e.ts > NOW() - make_interval(days => $1) GROUP BY e.surface, g.id),
             guided AS (
                SELECT e.surface, COUNT(DISTINCT e.ts::date)::int AS days FROM rsi_evidence e
                 WHERE e.masked_payload ? 'guidance_ids' AND e.masked_payload->'guidance_ids' <> '[]' AND e.ts > NOW() - make_interval(days => $1) GROUP BY e.surface)
             SELECT c.id::text, p.id::text AS promotion_id, c.rubric_id::text, c.kind, c.surface, c.scope_type, c.scope_id, c.target, c.content, r.behavior, r.context, r.boundary, r.counterexamples,
                    p.stage, p.canary_stage, p.stage_changed_at, p.paused_at, used.last_used_at, COALESCE(guided.days, 0) AS guided_days, merged.stage AS merged_stage, merged.canary_stage AS merged_canary_stage
               FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id AND c.status = p.stage JOIN rsi_rubrics r ON r.id = c.rubric_id LEFT JOIN used ON used.id = p.id::text AND used.surface = c.surface LEFT JOIN guided ON guided.surface = c.surface
               LEFT JOIN LATERAL (SELECT mp.stage, mp.canary_stage FROM rsi_suggestions s JOIN rsi_candidates mc ON mc.id = s.result_candidate_id JOIN rsi_promotions mp ON mp.candidate_id = mc.id
                                   WHERE c.id = ANY(s.member_ids) AND mp.stage IN ${APPLIED} AND mp.paused_at IS NULL AND mc.expires_at > NOW() ORDER BY mp.id DESC LIMIT 1) merged ON TRUE
              WHERE p.stage IN ${APPLIED} AND c.surface = ANY($3::text[]) AND c.expires_at > NOW() ORDER BY p.id LIMIT $2`,
            [p.idleDays, p.limit, [...p.surfaces]],
        );
        return result.rows;
    }

    /** 표면마다 마지막으로 훑었을 때의 모습(rsi/sleep-rules 의 surfaceState) — 사이클의 결과에 남아 있다 */
    async lastChecked(): Promise<Record<string, string>> {
        const result = await this.query<{ checked: Record<string, string> }>(
            `SELECT result->'sleep'->'checked' AS checked FROM rsi_cycles WHERE result->'sleep' ? 'checked' ORDER BY id DESC LIMIT 1`);
        return result.rows[0]?.checked ?? {};
    }

    /** 결정을 기다리는 제안의 수 — 지침의 정리와 이슈 초안은 서로의 자리를 차지하지 않게 따로 센다 */
    async countOpen(): Promise<{ guidance: number; issues: number }> {
        const result = await this.query<{ guidance: number; issues: number }>(
            `SELECT COUNT(*) FILTER (WHERE kind <> 'issue')::int AS guidance, COUNT(*) FILTER (WHERE kind = 'issue')::int AS issues FROM rsi_suggestions WHERE status = 'open'`);
        return result.rows[0] ?? { guidance: 0, issues: 0 };
    }

    async has(fingerprint: string): Promise<boolean> {
        return (await this.query('SELECT 1 FROM rsi_suggestions WHERE fingerprint = $1', [fingerprint])).rows.length > 0;
    }

    /** 같은 제안이 이미 있으면(결정한 것도) 넣지 않고 false */
    async insert(s: NewSuggestion): Promise<boolean> {
        const result = await this.query(
            `INSERT INTO rsi_suggestions (kind, surface, scope_type, scope_id, member_ids, reasons, detail, fingerprint)
             VALUES ($1, $2, $3, $4, $5::bigint[], $6::text[], $7::jsonb, $8) ON CONFLICT (fingerprint) DO NOTHING RETURNING id`,
            [s.kind, s.surface, s.scope?.type ?? null, s.scope?.id ?? null, [...s.memberIds], [...s.reasons], JSON.stringify(s.detail ?? {}), s.fingerprint],
        );
        return result.rows.length > 0;
    }

    /** 이슈 초안을 넣는다 — 같은 실패의 초안이 이미 있으면(결정한 것도) 넣지 않고 false */
    async insertIssue(i: NewIssue): Promise<boolean> {
        const result = await this.query(
            `INSERT INTO rsi_suggestions (kind, surface, scope_type, scope_id, rubric_id, reasons, detail, fingerprint)
             VALUES ('issue', $1, $2, $3, $4, $5::text[], $6::jsonb, $7) ON CONFLICT (fingerprint) DO NOTHING RETURNING id`,
            [i.surface, i.scope.type, i.scope.id, i.rubricId, [...i.reasons], JSON.stringify(i.detail), i.fingerprint],
        );
        return result.rows.length > 0;
    }

    /** 열린 것 먼저, 같은 묶음에서는 새 것부터 */
    async list(p: { status: SuggestionStatus | null; kind: SuggestionKind | null; limit: number }): Promise<SuggestionRow[]> {
        const result = await this.query<SuggestionRow>(
            `SELECT ${COLUMNS} FROM rsi_suggestions s WHERE ($1::text IS NULL OR s.status = $1) AND ($2::text IS NULL OR s.kind = $2)
              ORDER BY (s.status = 'open') DESC, s.id DESC LIMIT $3`, [p.status, p.kind, p.limit]);
        return result.rows;
    }

    async get(id: string): Promise<SuggestionRow | null> {
        return (await this.query<SuggestionRow>(`SELECT ${COLUMNS} FROM rsi_suggestions s WHERE s.id = $1`, [id])).rows[0] ?? null;
    }

    /** 후보들의 루브릭 — 먼저 만든 것부터 */
    async listRubrics(candidateIds: readonly string[]): Promise<MergedRubric[]> {
        return (await this.query<MergedRubric & Record<string, unknown>>(
            'SELECT r.behavior, r.context, r.boundary, r.counterexamples FROM rsi_candidates c JOIN rsi_rubrics r ON r.id = c.rubric_id WHERE c.id = ANY($1::bigint[]) ORDER BY c.id', [[...candidateIds]])).rows;
    }

    /** 결정을 남긴다 — 관리자만, 열려 있을 때만. 글은 비우되, 받아들인 이슈의 초안은 나중에도 옮겨 적을 수 있게 보존 기간 동안 둔다. 아니면 false */
    async decide(p: { id: string; status: 'accepted' | 'dismissed'; by: string; note: string; retired?: string }): Promise<boolean> {
        const retired: RetiredDetail | null = p.retired === undefined ? null : { retired_candidate_id: p.retired };
        const result = await this.query(
            `UPDATE rsi_suggestions SET status = $2, decided_by = $3, decided_at = NOW(), note = $4, detail = CASE WHEN kind = 'issue' AND $2::text = 'accepted' THEN detail ELSE COALESCE($5::jsonb, '{}') END
              WHERE id = $1 AND status = 'open' AND ${IS_ADMIN('$3')} RETURNING id`, [p.id, p.status, p.by, p.note, retired && JSON.stringify(retired)]);
        return result.rows.length > 0;
    }

    /**
     * 합치기를 받아들인다 — 원본들의 근거를 모두 이은 루브릭과, 합친 글의 초안 후보를 함께 만든다. 원본은 그대로 둔다.
     * 원본이 **모두** 관리자가 직접 쓴 것이면 이을 근거가 없으므로 합친 것도 그런 것으로 적는다(258) — 적지 않으면 근거를 잃은 것으로 보여 지워진다. 하나라도 사이클이 낸 것이면
     * 적지 않는다: 그 근거가 이미 사라졌다면 합친 것도 근거를 잃은 것이다. 올린 관리자에는 받아들인 이(by)를, 만든 이들의 표시에는 그와 원본을 쓴 이들을 적는다 — 이들은 승인할 수 없다.
     * 정리 제안이 비평을 거쳐야 만들어지므로(rsi/sleep) 비평은 통과로 적는다.
     * 관리자가 아니거나, 이미 결정됐거나, 그사이 원본이 내려갔거나, 같은 글의 후보가 이미 있으면 아무것도 하지 않고 null.
     */
    async acceptMerge(p: { id: string; by: string; /** by 의 표시(rsi/author-tag) */ tag: string; note: string; rubric: MergedRubric; draft: MergeDraft; ttlDays: number }): Promise<string | null> {
        return this.inTransaction('rsi suggestion accept', async (tx) => {
            const open = await tx.query(
                `SELECT s.id FROM rsi_suggestions s WHERE s.id = $1 AND s.status = 'open' AND s.kind = 'merge' AND ${MEMBERS_LIVE} AND ${IS_ADMIN('$2')} FOR UPDATE OF s`, [p.id, p.by]);
            if (open.rows.length === 0) return null;
            if ((await tx.query('SELECT 1 FROM rsi_candidates WHERE candidate_hash = $1 UNION ALL SELECT 1 FROM rsi_rejections WHERE candidate_hash = $1', [p.draft.candidate_hash])).rows.length > 0) return null;
            const { rubric: r, draft: d } = p;
            const created = await tx.query(
                `WITH s AS (SELECT * FROM rsi_suggestions WHERE id = $1),
                 first AS (SELECT c.kind, c.target FROM rsi_candidates c JOIN s ON c.id = s.member_ids[1]),
                 rubric AS (
                    INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, generator_model, content_hash, status)
                    SELECT surface, scope_type, scope_id, $2, $3, $4, $5::text[], $6::text, encode(sha256(convert_to('merge:' || fingerprint || ':' || id, 'UTF8')), 'hex'), 'accepted' FROM s RETURNING id),
                 links AS (
                    INSERT INTO rsi_rubric_evidence (rubric_id, evidence_id)
                    SELECT DISTINCT rubric.id, l.evidence_id FROM rubric CROSS JOIN s JOIN rsi_candidates c ON c.id = ANY(s.member_ids) JOIN rsi_rubric_evidence l ON l.rubric_id = c.rubric_id),
                 manual AS (
                    INSERT INTO rsi_manual_rubrics (rubric_id, created_by, author_tags, merged, critique, critiqued_at)
                    SELECT rubric.id, $13::text, ARRAY(SELECT DISTINCT t FROM rsi_candidates c JOIN rsi_manual_rubrics m ON m.rubric_id = c.rubric_id CROSS JOIN unnest(m.author_tags || $14::text) AS w(t) WHERE c.id = ANY(s.member_ids)),
                           TRUE, 'passed', s.created_at FROM rubric, s
                     WHERE NOT EXISTS (SELECT 1 FROM unnest(s.member_ids) AS u(id) WHERE NOT EXISTS (
                         SELECT 1 FROM rsi_candidates c JOIN rsi_manual_rubrics m ON m.rubric_id = c.rubric_id WHERE c.id = u.id)))
                 INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, target, content, hypothesis, editor_id, generator_model, budget_used, candidate_hash, expires_at)
                 SELECT rubric.id, first.kind, s.surface, s.scope_type, s.scope_id, first.target, $7, $8, $9, $6::text, $10, $11, NOW() + make_interval(days => $12) FROM rubric, s, first RETURNING id::text`,
                [p.id, r.behavior, r.context, r.boundary, r.counterexamples, d.generator_model, d.content, d.hypothesis, d.editor_id, d.budget_used, d.candidate_hash, p.ttlDays, p.by, p.tag]);
            const candidateId = (created.rows[0] as { id?: string } | undefined)?.id;
            if (!candidateId) throw new Error(`정리 제안 ${p.id} 의 후보를 만들지 못했습니다`);
            await tx.query(`UPDATE rsi_suggestions SET status = 'accepted', decided_by = $2, decided_at = NOW(), note = $3, detail = '{}', result_candidate_id = $4 WHERE id = $1`, [p.id, p.by, p.note, candidateId]);
            return candidateId;
        });
    }

    /** 합쳐서 만든 후보면 그 원본 후보들. 아니면 빈 목록 — 게이트가 원본과의 겹침을 중복으로 보지 않게 한다 */
    async mergedFrom(candidateId: string): Promise<string[]> {
        const result = await this.query<{ ids: string[] }>(`SELECT member_ids::text[] AS ids FROM rsi_suggestions WHERE result_candidate_id = $1`, [candidateId]);
        return result.rows[0]?.ids ?? [];
    }

    /** 이 후보가 원본이거나 결과인 합치기 — 계보에 싣는다 */
    async listMerges(candidateId: string): Promise<Array<{ at: Date; by: string; note: string | null; from: Array<{ id: string; status: string }>; to: { id: string; status: string } }>> {
        const result = await this.query<{ at: Date; by: string; note: string | null; from: Array<{ id: string; status: string }>; to: { id: string; status: string } }>(
            `SELECT s.decided_at AS at, s.decided_by AS by, s.note, jsonb_build_object('id', m.id::text, 'status', m.status) AS to,
                    (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id::text, 'status', c.status) ORDER BY c.id), '[]') FROM rsi_candidates c WHERE c.id = ANY(s.member_ids)) AS from
               FROM rsi_suggestions s JOIN rsi_candidates m ON m.id = s.result_candidate_id WHERE s.result_candidate_id = $1 OR $1::bigint = ANY(s.member_ids) ORDER BY s.id`, [candidateId]);
        return result.rows;
    }

    /** 대상이 내려갔거나 지워진 열린 제안과, 결정한 지 retentionDays 가 지난 제안을 지운다. 합쳐 만든 후보가 있는 것은 그 후보와 함께 지워진다 */
    async purge(retentionDays: number): Promise<number> {
        const result = await this.query(
            `DELETE FROM rsi_suggestions s
              WHERE (s.status = 'open' AND s.kind <> 'issue' AND NOT (${MEMBERS_LIVE})) OR (s.status <> 'open' AND s.result_candidate_id IS NULL AND s.decided_at < NOW() - make_interval(days => $1))`,
            [retentionDays]);
        return result.rowCount ?? 0;
    }
}
