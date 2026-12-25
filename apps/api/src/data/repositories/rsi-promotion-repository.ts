/**
 * @module data/repositories/rsi-promotion-repository
 * @description `rsi_promotions`(249) — 승인된 후보의 단계와, 지금 누구에게 적용되는가. 단계는 rsi_candidates.status 와 한 문장으로 옮긴다.
 * 승인·넓히기를 관리자만 할 수 있게 막는 SQL 이 여기 있어 Ring 0 에 고정한다. 화면용 조회와 참여자 목록은 다른 저장소에 둔다.
 */
import type { RsiCanaryStage } from '../../config/rsi';
import type { PublicObserved } from '../../rsi/canary-rules';
import type { EvidenceSurface } from '../../rsi/evidence-types';
import type { GuidanceItem, SourcedGuidance } from '../../rsi/guidance';
import type { PromotionStage, PromotionStep } from '../../rsi/promotion';
import { BaseRepository } from './base-repository';
import { RELEASED_HASH } from './rsi-candidate-repository';
import { COLLECTED } from './rsi-collection-repository';

/** 계정이 지워진 관리자의 자리에 적는 글 — 승인자 칸은 비울 수 없다 */
export const DELETED_ACCOUNT = 'deleted-account';
import type { RejectionStage } from './rsi-rejection-repository';

export interface PromotionRow {
    id: string;
    candidate_id: string;
    candidate_hash: string;
    surface: EvidenceSurface;
    stage: PromotionStage;
    canary_stage: RsiCanaryStage | null;
    approved_by: string;
    stage_changed_at: Date;
    /** 주입을 멈춘 때 — 멈추지 않았으면 null. 단계는 그대로다 */
    paused_at: Date | null;
    /** 직접 쓴 관리자가 스스로 승인했다(RSI_MANUAL_SECOND_APPROVER 를 껐을 때만) */
    self_approved: boolean;
    /** 승인할 때 쓴 관리자의 계정이 이미 지워져 있어, 승인자가 쓴 이와 다른지 확인하지 못했다 */
    writer_deleted: boolean;
}

/** 승인할 때 이력의 첫 줄에 적은 표시 — p 는 rsi_promotions */
export const APPROVAL_FLAG = (name: 'self_approved' | 'writer_deleted'): string => `COALESCE((p.history->0->>'${name}')::boolean, FALSE)`;

/**
 * 뒷받침이 있는 루브릭인가 — 남아 있는 실패 증거가 하나라도 있거나, 관리자가 직접 쓴 것이다(258). 직접 쓴 것에는 처음부터 증거가 없으므로 "잃었다" 고 보지 않는다.
 * 지침을 싣고 내리는 것, 루브릭을 지우는 것이 모두 이 조건을 쓴다. rubricId 는 그 문장에서 루브릭 id 를 가리키는 식.
 */
export const SUPPORTED = (rubricId: string): string => `(EXISTS (SELECT 1 FROM rsi_rubric_evidence l WHERE l.rubric_id = ${rubricId})
    OR EXISTS (SELECT 1 FROM rsi_manual_rubrics m WHERE m.rubric_id = ${rubricId}))`;

const jsonOrNull = (value: unknown): string | null => (value ? JSON.stringify(value) : null);
export const IS_ADMIN = (param: string): string => `EXISTS (SELECT 1 FROM users u WHERE u.id = ${param} AND u.role = 'admin')`;

/**
 * 승인자가 화면에서 본 것의 지문 — 적용될 글과 범위, 그리고 마지막 판정. 상세 조회가 내주고, 승인이 지금 것과 같은지 본다.
 * candidate_hash 는 띄어쓰기·문장부호·대소문자를 무시하므로 여기에 쓰지 않는다. c 는 rsi_candidates, reportId 는 마지막 판정의 id 다.
 */
export const REVIEW_HASH = (reportId: string): string =>
    `encode(sha256(convert_to(jsonb_build_array(c.kind, c.surface, c.scope_type, c.scope_id, c.target, c.content, c.replaces, ${reportId})::text, 'UTF8')), 'hex')`;

export class RsiPromotionRepository extends BaseRepository {
    /**
     * 승인 — 승인자가 관리자이고, 후보가 승인 대기이며, 마지막 판정이 지금 내용에 대한 pass·review 이고, 승인자가 본 것(reviewHash)이 지금 것과 같을 때만. 아니면 null.
     * 판정이 지금의 게이트 판과 Ring 0 으로 낸 것이어야 한다 — 규칙이나 평가 셋이 바뀐 뒤의 옛 판정은 근거가 되지 못한다.
     * 관리자가 직접 쓴 것은 비평을 통과해야 하고, 쓴 관리자가 아닌 다른 관리자만 승인할 수 있다(secondApprover 를 끄면 스스로 승인할 수 있고 이력에 남는다).
     * 쓴 관리자의 계정이 지워졌으면 견줄 수 없으므로 막지 않고 이력에 적는다. 만료는 승인한 때부터 다시 센다.
     */
    async approve(p: { candidateId: string; approver: string; reviewHash: string; reason?: string; kinds: readonly string[]; scopeTypes: readonly string[]; ttlDays: number; gateVersion: number; ring0Hash: string; secondApprover: boolean }): Promise<string | null> {
        const result = await this.query<{ id: string }>(
            `WITH ready AS (
                SELECT c.id, g.id AS report_id, CASE WHEN m.created_by = $2 THEN TRUE END AS self_approved, CASE WHEN m.created_by IS NULL AND NOT m.merged THEN TRUE END AS writer_deleted
                  FROM rsi_candidates c LEFT JOIN rsi_manual_rubrics m ON m.rubric_id = c.rubric_id
                  JOIN LATERAL (SELECT id, verdict, candidate_hash, gate_version, ring0_hash FROM rsi_gate_reports WHERE candidate_id = c.id ORDER BY id DESC LIMIT 1) g ON TRUE
                 WHERE c.id = $1 AND c.status = 'gated' AND c.expires_at > NOW() AND c.kind = ANY($3::text[]) AND c.scope_type = ANY($4::text[])
                   AND g.verdict IN ('pass', 'review') AND g.candidate_hash = c.candidate_hash AND g.gate_version = $8 AND g.ring0_hash = $9 AND ${REVIEW_HASH('g.id')} = $7 AND ${IS_ADMIN('$2')}
                   AND (m.rubric_id IS NULL OR (m.critique = 'passed' AND (NOT $10::boolean OR m.created_by IS DISTINCT FROM $2)))
             ), moved AS (
                UPDATE rsi_candidates SET status = 'approved', expires_at = NOW() + make_interval(days => $5), updated_at = NOW()
                 WHERE id IN (SELECT id FROM ready) AND status = 'gated' RETURNING id)
             INSERT INTO rsi_promotions (candidate_id, gate_report_id, approved_by, history)
             SELECT ready.id, ready.report_id, $2::text, jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('stage', 'approved', 'by', $2::text, 'at', NOW(), 'reason', $6::text, 'self_approved', ready.self_approved, 'writer_deleted', ready.writer_deleted)))
               FROM ready JOIN moved USING (id) RETURNING id::text`,
            [p.candidateId, p.approver, [...p.kinds], [...p.scopeTypes], p.ttlDays, p.reason ?? null, p.reviewHash, p.gateVersion, p.ring0Hash, p.secondApprover],
        );
        return result.rows[0]?.id ?? null;
    }

    /**
     * 통과한 판정이 낡은(그 뒤에 게이트 판이나 Ring 0 이 바뀐) 후보를 닫고 같은 글의 초안을 새로 만든다 — 처음부터 다시 재고 판정받는다.
     * 물린 것이 아니므로 거부 원장에 남기지 않는다. 낡았는지는 여기서 확인한다. 관리자가 아니거나 낡지 않았으면 아무것도 하지 않고 null.
     * 닫은 후보의 판정에 남기는 remeasured 를 평가 쪽이 읽는다 — 그 후보가 쓴 봉인은 같은 글을 다시 재는 것을 막지 않는다.
     */
    async remeasure(p: { candidateId: string; by: string; reason: string; ttlDays: number; gateVersion: number; ring0Hash: string }): Promise<string | null> {
        return this.inTransaction('rsi candidate remeasure', async (tx) => {
            const found = await tx.query(
                `SELECT c.candidate_hash, g.id AS report_id FROM rsi_candidates c
                   JOIN LATERAL (SELECT id, verdict, gate_version, ring0_hash FROM rsi_gate_reports WHERE candidate_id = c.id ORDER BY id DESC LIMIT 1) g ON TRUE
                  WHERE c.id = $1 AND c.status = 'gated' AND c.expires_at > NOW() AND g.verdict IN ('pass', 'review')
                    AND NOT (g.gate_version = $3 AND g.ring0_hash = $4) AND ${IS_ADMIN('$2')} FOR UPDATE OF c`, [p.candidateId, p.by, p.gateVersion, p.ring0Hash]);
            const old = found.rows[0] as { candidate_hash: string; report_id: string } | undefined;
            if (!old) return null;
            await tx.query(`UPDATE rsi_candidates SET status = 'expired', candidate_hash = ${RELEASED_HASH}, updated_at = NOW() WHERE id = $1`, [p.candidateId]);
            // 토큰은 처음 제안할 때 쓴 것이라 옮기지 않는다
            const created = await tx.query(
                `INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, target, parent_version, replaces, content, hypothesis, editor_id, generator_model, candidate_hash, expires_at)
                 SELECT rubric_id, kind, surface, scope_type, scope_id, target, parent_version, replaces, content, hypothesis, editor_id, generator_model, $2, NOW() + make_interval(days => $3)
                   FROM rsi_candidates WHERE id = $1 RETURNING id::text`, [p.candidateId, old.candidate_hash, p.ttlDays]);
            const { id } = created.rows[0] as { id: string };
            await tx.query(
                `UPDATE rsi_gate_reports SET report = report || jsonb_build_object('remeasured', jsonb_build_object('candidate_id', $2::text, 'by', $3::text, 'at', NOW(), 'reason', $4::text)) WHERE id = $1`,
                [old.report_id, id, p.by, p.reason]);
            // 여러 지침을 합친 후보면 새 후보가 그 결과를 잇는다
            await tx.query('UPDATE rsi_suggestions SET result_candidate_id = $2 WHERE result_candidate_id = $1', [p.candidateId, id]);
            return id;
        });
    }

    /** 이 후보를 닫고 다시 재기로 한 일과, 이 후보가 그렇게 생긴 일 — 계보에 싣는다 */
    async listRemeasures(candidateId: string): Promise<Array<{ at: string; by: string; note: string; from: Array<{ id: string; status: string }>; to: { id: string; status: string } }>> {
        const result = await this.query<{ at: string; by: string; note: string; from: Array<{ id: string; status: string }>; to: { id: string; status: string } }>(
            `SELECT g.report #>> '{remeasured,at}' AS at, g.report #>> '{remeasured,by}' AS by, g.report #>> '{remeasured,reason}' AS note,
                    jsonb_build_array(jsonb_build_object('id', o.id::text, 'status', o.status)) AS from, jsonb_build_object('id', n.id::text, 'status', n.status) AS to
               FROM rsi_gate_reports g JOIN rsi_candidates o ON o.id = g.candidate_id JOIN rsi_candidates n ON n.id::text = g.report #>> '{remeasured,candidate_id}'
              WHERE g.report ? 'remeasured' AND $1 IN (o.id, n.id) ORDER BY g.id`, [candidateId]);
        return result.rows;
    }

    async get(id: string): Promise<PromotionRow | null> {
        const result = await this.query<PromotionRow>(
            `SELECT p.id::text, p.candidate_id::text, c.candidate_hash, c.surface, p.stage, p.canary_stage, p.approved_by, p.stage_changed_at, p.paused_at, ${APPROVAL_FLAG('self_approved')} AS self_approved, ${APPROVAL_FLAG('writer_deleted')} AS writer_deleted
               FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id WHERE p.id = $1`,
            [id],
        );
        return result.rows[0] ?? null;
    }

    /** 단계를 넓히거나 좁힌다. 그사이 바뀌었거나 만료됐거나 관리자가 아니면 아무것도 하지 않고 false. 멈춘 것은 좁힐 수만 있고, 좁혀도 멈춘 채다 */
    async move(p: { id: string; from: PromotionStep; to: PromotionStep; widens: boolean; by: string; reason?: string }): Promise<boolean> {
        const result = await this.query(
            `WITH p AS (
                UPDATE rsi_promotions SET stage = $4, canary_stage = $5, stage_changed_at = NOW(),
                       history = history || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('stage', $4::text, 'canary_stage', $5::text, 'by', $6::text, 'at', NOW(), 'reason', $7::text)))
                 WHERE id = $1 AND stage = $2 AND canary_stage IS NOT DISTINCT FROM $3 AND (paused_at IS NULL OR NOT $8::boolean)
                   AND EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.id = candidate_id AND c.status = $2 AND c.expires_at > NOW()) AND ${IS_ADMIN('$6')}
             RETURNING candidate_id)
             UPDATE rsi_candidates c SET status = $4, updated_at = NOW() FROM p WHERE c.id = p.candidate_id RETURNING c.id`,
            [p.id, p.from.stage, p.from.canaryStage, p.to.stage, p.to.canaryStage, p.by, p.reason ?? null, p.widens],
        );
        return result.rows.length > 0;
    }

    /** 주입을 멈춘다 — 단계는 그대로 두고 원장에도 남기지 않는다. 적용 중이 아니거나 이미 멈췄으면 false */
    async pause(p: { id: string; by: string; reason: string; reasons?: readonly string[]; observed?: PublicObserved | null }): Promise<boolean> {
        const result = await this.query(
            `UPDATE rsi_promotions SET paused_at = NOW(),
                    history = history || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('stage', stage, 'canary_stage', canary_stage, 'event', 'paused', 'by', $2::text, 'at', NOW(), 'reason', $3::text))
                        || jsonb_build_object('reasons', to_jsonb($4::text[]), 'observed', $5::jsonb))
              WHERE id = $1 AND stage IN ('canary', 'active') AND paused_at IS NULL RETURNING id`, [p.id, p.by, p.reason, [...(p.reasons ?? [])], jsonOrNull(p.observed)]);
        return result.rows.length > 0;
    }

    /**
     * 멈춘 것을 다시 적용한다 — 관리자만. 멈추지 않았거나 만료됐으면 false.
     * 감시가 마지막으로 센 때(seen_at)를 남긴다. 그때까지의 안전 이벤트는 관리자가 보고 정한 것이라 감시가 다시 세지 않는다.
     */
    async resume(p: { id: string; by: string; reason?: string }): Promise<boolean> {
        const result = await this.query(
            `UPDATE rsi_promotions SET paused_at = NULL,
                    history = history || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('stage', stage, 'canary_stage', canary_stage, 'event', 'resumed', 'by', $2::text, 'at', NOW(), 'reason', $3::text,
                        'seen_at', COALESCE((observed->>'observed_at')::timestamptz, paused_at))))
              WHERE id = $1 AND stage <> 'demoted' AND paused_at IS NOT NULL
                AND EXISTS (SELECT 1 FROM rsi_candidates c WHERE c.id = candidate_id AND c.expires_at > NOW()) AND ${IS_ADMIN('$2')} RETURNING id`, [p.id, p.by, p.reason ?? null]);
        return result.rows.length > 0;
    }

    /**
     * 적용을 그만두고, 같은 제안이 다시 올라오지 않게 원장에 남긴다 — 한 문장이라 하나만 되는 일이 없다. 관리자가 아니어도 되고(자동 강등), 만료됐어도 된다.
     * mayReturn 이면 원장에 남기지 않고 후보를 만료로 닫는다. 그사이 단계가 바뀌었으면 false.
     */
    async demote(p: { id: string; from: PromotionStep; by: string; reason: string; ledger: { stage: RejectionStage; reasons: readonly string[] }; mayReturn: boolean; observed?: PublicObserved | null }): Promise<boolean> {
        const result = await this.query(
            `WITH p AS (
                UPDATE rsi_promotions SET stage = 'demoted', canary_stage = NULL, paused_at = NULL, stage_changed_at = NOW(),
                       history = history || jsonb_build_array(jsonb_build_object('stage', 'demoted', 'by', $4::text, 'at', NOW(), 'reason', $5::text, 'reasons', to_jsonb($7::text[]), 'observed', $9::jsonb))
                 WHERE id = $1 AND stage = $2 AND canary_stage IS NOT DISTINCT FROM $3 RETURNING id, candidate_id),
             c AS (
                UPDATE rsi_candidates SET status = CASE WHEN $8::boolean THEN 'expired' ELSE 'demoted' END, candidate_hash = CASE WHEN $8 THEN ${RELEASED_HASH} ELSE candidate_hash END, updated_at = NOW() FROM p WHERE rsi_candidates.id = p.candidate_id
             RETURNING rsi_candidates.*, p.id AS promotion_id),
             ledger AS (
                INSERT INTO rsi_rejections (candidate_hash, stage, reasons, rubric_id, kind, surface, scope_type, scope_id, gate_snapshot)
                SELECT candidate_hash, $6, $7::text[], rubric_id, kind, surface, scope_type, scope_id, jsonb_build_object('promotion', promotion_id::text, 'note', $5::text) FROM c WHERE NOT $8
                    ON CONFLICT (candidate_hash) DO NOTHING)
             SELECT id FROM c`,
            [p.id, p.from.stage, p.from.canaryStage, p.by, p.reason, p.ledger.stage, [...p.ledger.reasons], p.mayReturn, jsonOrNull(p.observed)],
        );
        return result.rows.length > 0;
    }

    /** 승인됐거나 적용 중인데 근거가 하나도 남지 않은 것 — 근거를 낸 사람이 모두 떠났거나 수집을 껐다 */
    async listUnsupported(): Promise<Array<{ id: string; candidate_id: string; stage: PromotionStage; canary_stage: RsiCanaryStage | null }>> {
        const result = await this.query<{ id: string; candidate_id: string; stage: PromotionStage; canary_stage: RsiCanaryStage | null }>(
            `SELECT p.id::text, p.candidate_id::text, p.stage, p.canary_stage FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id
              WHERE p.stage <> 'demoted' AND NOT ${SUPPORTED('c.rubric_id')} ORDER BY p.id`);
        return result.rows;
    }

    /** 계정이 지워진 관리자의 id 를 승인·이력·정리 결정·다시 재기에서 비운다 — 언제 어떻게 정했는지는 남는다. 주기 작업(system:…)은 계정이 아니다 */
    async forgetAccounts(): Promise<number> {
        const gone = (id: string): string => `(${id} IS NOT NULL AND ${id} NOT LIKE 'system:%' AND ${id} <> $1 AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = ${id}))`;
        const promotions = await this.query(
            `UPDATE rsi_promotions p SET approved_by = CASE WHEN ${gone('p.approved_by')} THEN $1 ELSE p.approved_by END,
                    history = (SELECT jsonb_agg(CASE WHEN ${gone("h->>'by'")} THEN jsonb_set(h, '{by}', to_jsonb($1::text)) ELSE h END ORDER BY n) FROM jsonb_array_elements(p.history) WITH ORDINALITY t(h, n))
              WHERE ${gone('p.approved_by')} OR EXISTS (SELECT 1 FROM jsonb_array_elements(p.history) h WHERE ${gone("h->>'by'")})`, [DELETED_ACCOUNT]);
        const suggestions = await this.query(`UPDATE rsi_suggestions s SET decided_by = $1 WHERE ${gone('s.decided_by')}`, [DELETED_ACCOUNT]);
        const by = "g.report #>> '{remeasured,by}'";
        const remeasured = await this.query(`UPDATE rsi_gate_reports g SET report = jsonb_set(g.report, '{remeasured,by}', to_jsonb($1::text)) WHERE ${gone(`(${by})`)}`, [DELETED_ACCOUNT]);
        return (promotions.rowCount ?? 0) + (suggestions.rowCount ?? 0) + (remeasured.rowCount ?? 0);
    }

    /** 이 후보가 합쳐서 대신하는 원본들의 승격 id — 합친 후보가 아니면 빈 목록. 평가의 후보 id 는 숫자가 아닐 수 있어 글로 견준다 */
    async listMergedOriginals(candidateId: string): Promise<string[]> {
        const result = await this.query<{ id: string }>(
            'SELECT o.id::text FROM rsi_suggestions s JOIN rsi_promotions o ON o.candidate_id = ANY(s.member_ids) WHERE s.result_candidate_id::text = $1 ORDER BY o.id', [candidateId]);
        return result.rows.map((r) => r.id);
    }

    /**
     * 이 사용자에게 적용 중인 지침 — 전체 적용이거나, 사용자가 그 카나리 단계의 대상일 때. 멈춘 것은 뺀다. 먼저 승인된 것부터.
     * 지금 신호를 모으지 않는 사용자(수집을 껐거나 고지를 보지 않음)에게는 카나리의 지침을 주지 않는다 — 나빠져도 감시가 볼 수 없다.
     * 근거가 하나도 남지 않은 지침은 아무에게도 주지 않는다(관리자가 직접 쓴 것은 빼고 — SUPPORTED). 내렸다는 기록은 보존 정리가 하루에 한 번 남긴다(rsi/retention).
     * 여러 지침을 합쳐 만든 것이면 그 원본의 승격 id 를 replaces 로 준다(255). 원본을 빼는 것은 범위를 가린 뒤에 rsi/guidance 가 한다.
     */
    async listApplicable(p: { surface: EvidenceSurface; userId: string; canaryStages: readonly RsiCanaryStage[]; limit: number }): Promise<SourcedGuidance[]> {
        const result = await this.query<Omit<GuidanceItem, 'expires_at' | 'scope'> & { scope_type: GuidanceItem['scope']['type']; scope_id: string; expires_at: Date; replaces: string[] }>(
            `SELECT p.id::text, c.kind, c.scope_type, c.scope_id, c.content AS text, c.expires_at, p.stage,
                    ARRAY(SELECT o.id::text FROM rsi_suggestions s JOIN rsi_promotions o ON o.candidate_id = ANY(s.member_ids) WHERE s.result_candidate_id = c.id) AS replaces
               FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id
              WHERE c.surface = $1 AND c.status = p.stage AND c.expires_at > NOW() AND p.paused_at IS NULL
                AND ${SUPPORTED('c.rubric_id')}
                AND (p.stage = 'active' OR (p.stage = 'canary' AND p.canary_stage = ANY($3::text[])
                    AND ${COLLECTED('$2::text', 'NOW()')} AND (
                        p.canary_stage = 'all' OR ${IS_ADMIN('$2')}
                        OR (p.canary_stage = 'opt_in' AND EXISTS (SELECT 1 FROM rsi_canary_opt_ins o WHERE o.user_id = $2)))))
              ORDER BY (p.stage = 'active') DESC, p.id LIMIT $4`,
            [p.surface, p.userId, [...p.canaryStages], p.limit],
        );
        return result.rows.map(({ scope_type, scope_id, expires_at, ...row }) => ({ ...row, scope: { type: scope_type, id: scope_id }, expires_at: expires_at.toISOString() }));
    }
}
