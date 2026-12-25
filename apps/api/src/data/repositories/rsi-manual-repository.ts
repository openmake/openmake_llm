/**
 * @module data/repositories/rsi-manual-repository
 * @description 관리자가 직접 쓴 RSI 후보 — 루브릭·출처(`rsi_manual_rubrics`, 258)·초안 후보·감사 기록을 함께 넣고, 비평의 결과와 그 하루 예산(`rsi_manual_critiques`),
 * 지금 비평 중이거나 하루 안에 물린 글(`rsi_manual_checks`)을 적는다. 글의 검증은 rsi/manual 이 한다.
 */
import { LIVE_STATUSES, PENDING_STATUSES, type CandidateRecord, type CritiqueResult } from '../../rsi/candidate-types';
import type { TransactionClient } from '../retry-wrapper';
import { BaseRepository, type QueryParam } from './base-repository';
import type { ProposableRubric } from './rsi-candidate-repository';
import { IS_ADMIN } from './rsi-promotion-repository';

/** 저장할 후보 — 루브릭은 함께 만들고, 사이클과 모델에서 나온 것이 아니다 */
export type ManualCandidate = Omit<CandidateRecord, 'rubricId' | 'cycleId' | 'generatorModel' | 'parentVersion'>;
export interface ManualLimits { maxPending: number; maxOpenPerScope: number }
/** 자리가 없거나 같은 글이 이미 있어 넣지 못하는 까닭. matched 는 같은 글의 후보 */
export interface ManualBlock { reason: 'pending_full' | 'scope_full' | 'duplicate'; matched: string[] }
/** 저장된 직접 쓴 후보와 그 루브릭 — 비평을 돌리는 데 쓴다 */
export interface StoredManual { candidate: CandidateRecord; rubric: ProposableRubric; status: string; critique: CritiqueResult | null }
type Asker = { query: (sql: string, params: QueryParam[]) => Promise<{ rows: unknown[] }> };

const LOCK = 'rsi-manual-candidate';
const BUDGET_LOCK = 'rsi-manual-critique';
/** 예산을 세는 기록을 두는 날 수 — 하루치만 세므로 그보다 조금 길면 된다 */
const CRITIQUE_LOG_DAYS = 7;
/** 비평 모델이 물린 글을 다시 받지 않는 시간 */
const REFUSED_HOURS = 24;
const UNIQUE_VIOLATION = '23505';

export class RsiManualRepository extends BaseRepository {
    /** 지금 넣을 수 없는 까닭. 넣을 수 있으면 null — 모델을 부르기 전에 보고, 넣을 때 다시 본다 */
    async blockedBy(c: ManualCandidate, limits: ManualLimits): Promise<ManualBlock | null> {
        return blockOf({ query: (sql, params) => this.query(sql, params) }, c, limits);
    }

    /**
     * 초안 후보를 넣는다. 관리자가 아니면 null. 단추를 두 번 눌러도 하나만 생기게 차례를 세우고, 그사이 사이클이 같은 글을 넣었으면 duplicate 다.
     * 루브릭의 행동·맥락·경계는 관리자가 적은 글 그대로다. 반례 칸은 비울 수 없어 경계를 적는다.
     * onCreated 는 같은 트랜잭션(tx)에서 돈다 — 던지면 아무것도 남지 않고, 감사 기록 없이 후보만 생기거나 후보 없이 감사 기록만 남는 일이 없다.
     */
    async insert(c: ManualCandidate, p: { by: string; /** by 의 표시(rsi/author-tag) */ tag: string; boundary: string; behavior: string; critique: CritiqueResult | null; ttlDays: number; onCreated: (id: string, tx: TransactionClient) => Promise<void> } & ManualLimits): Promise<{ id: string } | { blocked: ManualBlock } | null> {
        try {
            return await this.inTransaction('rsi manual candidate', async (tx) => {
                await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [LOCK]);
                const blocked = await blockOf(tx, c, p);
                if (blocked) return { blocked };
                const created = await tx.query(
                    `WITH rubric AS (
                        INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash, status)
                        SELECT $2, $3, $4, $5, $6, $7, ARRAY[$7::text], encode(sha256(convert_to('manual:' || $8::text || ':' || clock_timestamp(), 'UTF8')), 'hex'), 'accepted' WHERE ${IS_ADMIN('$1::text')}
                        RETURNING id, surface, scope_type, scope_id),
                     source AS (INSERT INTO rsi_manual_rubrics (rubric_id, created_by, author_tags, critique, critiqued_at) SELECT id, $1::text, ARRAY[$17::text], $9::text, CASE WHEN $9::text IS NULL THEN NULL ELSE NOW() END FROM rubric)
                     INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, target, replaces, content, hypothesis, editor_id, budget_used, candidate_hash, expires_at)
                     SELECT id, $10, surface, scope_type, scope_id, $11, $12, $13, $6, $14, $15, $8::text, NOW() + make_interval(days => $16) FROM rubric RETURNING id::text`,
                    [p.by, c.surface, c.scopeType, c.scopeId, p.behavior, c.hypothesis, p.boundary, c.candidateHash, p.critique, c.kind, c.target, c.replaces, c.content, c.editorId, c.budgetUsed, p.ttlDays, p.tag]);
                const row = created.rows[0] as { id: string } | undefined;
                if (row) await p.onCreated(row.id, tx);
                return row ?? null;
            });
        } catch (e) {
            if ((e as { code?: unknown }).code !== UNIQUE_VIOLATION) throw e;
            return { blocked: (await this.blockedBy(c, p)) ?? { reason: 'duplicate', matched: [] } };
        }
    }

    /** 직접 쓴 후보 하나. 직접 쓴 것이 아니면 null */
    async get(candidateId: string): Promise<StoredManual | null> {
        const { rows } = await this.query<{ candidate: CandidateRecord; rubric: Omit<ProposableRubric, 'tools' | 'open_in_scope'>; status: string; critique: CritiqueResult | null }>(
            `SELECT jsonb_build_object('rubricId', c.rubric_id::text, 'cycleId', NULL, 'kind', c.kind, 'surface', c.surface, 'scopeType', c.scope_type, 'scopeId', c.scope_id, 'target', c.target,
                        'parentVersion', c.parent_version, 'replaces', c.replaces, 'content', c.content, 'hypothesis', c.hypothesis, 'editorId', c.editor_id, 'generatorModel', c.generator_model,
                        'budgetUsed', c.budget_used, 'candidateHash', c.candidate_hash) AS candidate,
                    jsonb_build_object('id', r.id::text, 'surface', r.surface, 'scope_type', r.scope_type, 'scope_id', r.scope_id, 'behavior', r.behavior, 'context', r.context,
                        'boundary', r.boundary, 'counterexamples', r.counterexamples) AS rubric, CASE WHEN c.expires_at <= NOW() THEN 'expired' ELSE c.status END AS status, m.critique
               FROM rsi_candidates c JOIN rsi_rubrics r ON r.id = c.rubric_id JOIN rsi_manual_rubrics m ON m.rubric_id = r.id WHERE c.id = $1`, [candidateId]);
        const row = rows[0];
        return row ? { ...row, rubric: { ...row.rubric, tools: row.candidate.target ? [row.candidate.target] : [], open_in_scope: 0 } } : null;
    }

    /** 비평의 결과를 적는다 — 아직 비평하지 않은 것에만. 이미 결과가 있으면 false(먼저 끝난 쪽을 지킨다) */
    async recordCritique(rubricId: string, result: CritiqueResult, reasons: readonly string[]): Promise<boolean> {
        const updated = await this.query(
            'UPDATE rsi_manual_rubrics SET critique = $2, critique_reasons = $3::text[], critiqued_at = NOW() WHERE rubric_id = $1 AND critique IS NULL RETURNING rubric_id', [rubricId, result, [...reasons]]);
        return updated.rows.length > 0;
    }

    /**
     * 비평에 쓸 토큰을 미리 잡는다 — 지난 24시간에 쓴 것과 더해 서버 전체나 관리자 한 명의 상한을 넘으면 어느 쪽인지 돌려준다. 끝나면 settleCritique 로 실제 쓴 것으로 고친다.
     * 관리자의 상한이 비평 한 번에 못 미쳐도 하루 한 번은 할 수 있다.
     */
    async reserveCritique(tokens: number, p: { tag: string; dailyLimit: number; adminLimit: number }): Promise<{ id: string } | 'daily_budget' | 'admin_budget'> {
        return this.inTransaction('rsi manual critique budget', async (tx) => {
            await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [BUDGET_LOCK]);
            const spent = await tx.query(
                `SELECT COALESCE(SUM(tokens), 0)::int AS total, COALESCE(SUM(tokens) FILTER (WHERE admin_tag = $1), 0)::int AS mine
                   FROM rsi_manual_critiques WHERE created_at > NOW() - INTERVAL '24 hours'`, [p.tag]);
            const { total, mine } = spent.rows[0] as { total: number; mine: number };
            if (total + tokens > p.dailyLimit) return 'daily_budget';
            if (mine > 0 && mine + tokens > p.adminLimit) return 'admin_budget';
            const reserved = await tx.query('INSERT INTO rsi_manual_critiques (admin_tag, tokens) VALUES ($1, $2) RETURNING id::text', [p.tag, tokens]);
            return reserved.rows[0] as { id: string };
        });
    }

    async settleCritique(id: string, tokens: number): Promise<void> {
        await this.query('UPDATE rsi_manual_critiques SET tokens = $2 WHERE id = $1', [id, tokens]);
    }

    /**
     * 이 글의 비평을 맡는다 — 다른 요청이 비평하고 있으면 running, 하루 안에 비평 모델이 물렸으면 refused. 맡았으면 끝나고 finishCheck 를 부른다.
     * staleSeconds 가 지나도 끝나지 않은 것은 멈춘 것으로 보고 넘겨받는다.
     */
    async claimCheck(hash: string, staleSeconds: number): Promise<'claimed' | 'running' | 'refused'> {
        const claimed = await this.query(
            `INSERT INTO rsi_manual_checks AS k (candidate_hash) VALUES ($1)
             ON CONFLICT (candidate_hash) DO UPDATE SET refused = FALSE, checked_at = NOW()
              WHERE k.checked_at < NOW() - CASE WHEN k.refused THEN make_interval(hours => $2) ELSE make_interval(secs => $3) END RETURNING candidate_hash`, [hash, REFUSED_HOURS, staleSeconds]);
        if (claimed.rows.length > 0) return 'claimed';
        const { rows } = await this.query<{ refused: boolean }>('SELECT refused FROM rsi_manual_checks WHERE candidate_hash = $1', [hash]);
        return rows[0]?.refused ? 'refused' : 'running';
    }

    /** 맡은 비평을 끝낸다 — 비평 모델이 물렸으면 그 글을 하루 동안 적어 두고, 아니면 자리만 비운다 */
    async finishCheck(hash: string, refused: boolean): Promise<void> {
        await this.query(refused
            ? 'UPDATE rsi_manual_checks SET refused = TRUE, checked_at = NOW() WHERE candidate_hash = $1'
            : 'DELETE FROM rsi_manual_checks WHERE candidate_hash = $1 AND NOT refused', [hash]);
    }

    /** 예산을 세는 기록과 물린 글의 지문 가운데 묵은 것을 지운다 */
    async purge(): Promise<number> {
        const critiques = await this.query('DELETE FROM rsi_manual_critiques WHERE created_at < NOW() - make_interval(days => $1)', [CRITIQUE_LOG_DAYS]);
        const checks = await this.query('DELETE FROM rsi_manual_checks WHERE checked_at < NOW() - make_interval(hours => $1)', [REFUSED_HOURS]);
        return (critiques.rowCount ?? 0) + (checks.rowCount ?? 0);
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
