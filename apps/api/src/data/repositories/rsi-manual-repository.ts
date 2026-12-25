/**
 * @module data/repositories/rsi-manual-repository
 * @description 관리자가 직접 쓴 RSI 후보 — 루브릭·출처(`rsi_manual_rubrics`, 258)·초안 후보를 함께 넣는다. 글의 검증은 rsi/manual 이 한다.
 */
import type { CycleBlock } from '../../rsi/cycle';
import { LIVE_STATUSES, PENDING_STATUSES, type CandidateRecord } from '../../rsi/candidate-types';
import { BaseRepository, type QueryParam } from './base-repository';
import { IS_ADMIN } from './rsi-promotion-repository';

/** 저장할 후보 — 루브릭은 함께 만들고, 사이클과 모델에서 나온 것이 아니다 */
export type ManualCandidate = Omit<CandidateRecord, 'rubricId' | 'cycleId' | 'generatorModel' | 'parentVersion'>;
export interface ManualLimits { maxPending: number; maxOpenPerScope: number }
/** 자리가 없거나 같은 글이 이미 있어 넣지 못하는 까닭. matched 는 같은 글의 후보 */
export interface ManualBlock { reason: 'pending_full' | 'scope_full' | 'duplicate'; matched: string[] }
type Asker = { query: (sql: string, params: QueryParam[]) => Promise<{ rows: unknown[] }> };

const LOCK = 'rsi-manual-candidate';

export class RsiManualRepository extends BaseRepository {
    /** 지금 넣을 수 없는 까닭. 넣을 수 있으면 null — 모델을 부르기 전에 보고, 넣을 때 다시 본다 */
    async blockedBy(c: ManualCandidate, limits: ManualLimits): Promise<ManualBlock | null> {
        return blockOf({ query: (sql, params) => this.query(sql, params) }, c, limits);
    }

    /**
     * 초안 후보를 넣는다. 관리자가 아니면 null. 단추를 두 번 눌러도 하나만 생기게 차례를 세운다.
     * 루브릭의 행동·맥락·경계는 관리자가 적은 글 그대로다. 반례 칸은 비울 수 없어 경계를 적는다.
     */
    async insert(c: ManualCandidate, p: { by: string; boundary: string; behavior: string; critiqueSkipped: CycleBlock | null; ttlDays: number } & ManualLimits): Promise<{ id: string } | { blocked: ManualBlock } | null> {
        return this.inTransaction('rsi manual candidate', async (tx) => {
            await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [LOCK]);
            const blocked = await blockOf(tx, c, p);
            if (blocked) return { blocked };
            const created = await tx.query(
                `WITH rubric AS (
                    INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash, status)
                    SELECT $2, $3, $4, $5, $6, $7, ARRAY[$7::text], encode(sha256(convert_to('manual:' || $8::text || ':' || clock_timestamp(), 'UTF8')), 'hex'), 'accepted' WHERE ${IS_ADMIN('$1::text')}
                    RETURNING id, surface, scope_type, scope_id),
                 source AS (INSERT INTO rsi_manual_rubrics (rubric_id, created_by, critique_skipped) SELECT id, $1::text, $9 FROM rubric)
                 INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, target, replaces, content, hypothesis, editor_id, budget_used, candidate_hash, expires_at)
                 SELECT id, $10, surface, scope_type, scope_id, $11, $12, $13, $6, $14, $15, $8::text, NOW() + make_interval(days => $16) FROM rubric RETURNING id::text`,
                [p.by, c.surface, c.scopeType, c.scopeId, p.behavior, c.hypothesis, p.boundary, c.candidateHash, p.critiqueSkipped, c.kind, c.target, c.replaces, c.content, c.editorId, c.budgetUsed, p.ttlDays]);
            return (created.rows[0] as { id: string } | undefined) ?? null;
        });
    }
}

async function blockOf(db: Asker, c: ManualCandidate, limits: ManualLimits): Promise<ManualBlock | null> {
    const { rows } = await db.query(
        `SELECT (SELECT 'candidate:' || id FROM rsi_candidates WHERE candidate_hash = $1) AS same,
                COUNT(*) FILTER (WHERE status = ANY($5::text[]))::int AS pending,
                COUNT(*) FILTER (WHERE surface = $2 AND scope_type = $3 AND scope_id = $4)::int AS open_in_scope
           FROM rsi_candidates WHERE status = ANY($5::text[]) OR status = ANY($6::text[])`,
        [c.candidateHash, c.surface, c.scopeType, c.scopeId, [...PENDING_STATUSES], [...LIVE_STATUSES]]);
    const { same, pending, open_in_scope: openInScope } = rows[0] as { same: string | null; pending: number; open_in_scope: number };
    if (same) return { reason: 'duplicate', matched: [same] };
    if (pending >= limits.maxPending) return { reason: 'pending_full', matched: [] };
    return openInScope >= limits.maxOpenPerScope ? { reason: 'scope_full', matched: [] } : null;
}
