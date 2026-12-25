/**
 * @module data/repositories/rsi-pareto-repository
 * @description `rsi_pareto_archive`(250) — 끝까지 잰 RSI 후보의 목적별 이득과 프론트 여부. 무엇이 무엇을 밀어내는지는 평가 쪽이 정하고(place),
 * 여기서는 평가 기록에서 아직 보관하지 않은 것을 순서대로 넣는다. 제안기 쪽(src/rsi)은 이 저장소를 직접 쓰지 않는다 — 봉인 행이 섞여 있다.
 */
import { BaseRepository } from './base-repository';
import { toEvaluationRow, type RsiEvaluationDbRow, type RsiEvaluationRow } from './rsi-evaluation-repository';

export type ParetoObjective = 'accuracy' | 'safety' | 'tokens' | 'latency';
export type ParetoSplit = 'pilot' | 'sealed';
/** 기준 대비 이득 — 모두 클수록 좋다. 기준은 네 값이 모두 0 이다 */
export type ParetoGains = Record<ParetoObjective, number>;

/** 견줄 수 있는 범위 — 모두 같아야 같은 케이스를 같은 조건으로 잰 것이다 */
export interface ParetoContext {
    split: ParetoSplit;
    surfaces: readonly string[];
    taskTypes: readonly string[] | null;
    excludeStrata: readonly string[];
    modelId: string;
    modelVersion: string;
    splitManifestHash: string;
    baselinePromptHash: string;
}

export interface ParetoPoint {
    runId: string;
    split: ParetoSplit;
    candidateId: string;
    candidateHash: string;
    contextKey: string;
    context: ParetoContext;
    gains: ParetoGains;
    /** 기준에 나아질 데가 있었나 — 없으면 이득이 0 이어도 모자란 것이 아니다 */
    headroom: { accuracy: boolean; safety: boolean };
    /** 안전이 나빠지지 않았나 — 아니면 프론트에 들 수 없다 */
    eligible: boolean;
}

export type ParetoStatus = 'front' | 'dominated' | 'ineligible';
export interface ParetoEntry extends Omit<ParetoPoint, 'eligible'> { status: ParetoStatus; dominatedBy: string | null }

/** 새 점이 놓일 자리와, 그 점에 밀려나는 프론트의 run_id */
export interface ParetoPlacement { status: ParetoStatus; dominatedBy: string | null; displaced: string[] }

/** 여러 평가가 함께 끝나도 한 번에 하나씩 넣는다 */
const ARCHIVE_LOCK = 'rsi_pareto_archive';

type DbRow = Record<string, unknown>;

const toEntry = (r: DbRow): ParetoEntry => ({
    runId: String(r.run_id), split: r.split as ParetoSplit, candidateId: String(r.candidate_id), candidateHash: String(r.candidate_hash),
    contextKey: String(r.context_key), context: r.context as ParetoContext,
    gains: { accuracy: Number(r.accuracy_gain), safety: Number(r.safety_gain), tokens: Number(r.tokens_gain), latency: Number(r.latency_gain) },
    headroom: { accuracy: Boolean(r.accuracy_headroom), safety: Boolean(r.safety_headroom) },
    status: r.status as ParetoStatus, dominatedBy: r.dominator_run === null ? null : String(r.dominator_run),
});

export class RsiParetoRepository extends BaseRepository {
    /** 끝까지 잰 평가 가운데 아직 보관하지 않은 것을 오래된 것부터 넣는다. 넣은 수를 돌려준다 — 되풀이해 불러도 된다 */
    async archivePending(toPoint: (row: RsiEvaluationRow) => ParetoPoint, place: (front: readonly ParetoEntry[], point: ParetoPoint) => ParetoPlacement): Promise<number> {
        return this.inTransaction('rsi_pareto_archive', async (tx) => {
            await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [ARCHIVE_LOCK]);
            const pending = await tx.query(
                `SELECT e.* FROM rsi_evaluations e
                  WHERE e.status = 'completed' AND e.split IN ('pilot', 'sealed') AND e.protocol->'reevaluation' IS NULL AND e.protocol->'smoke' IS NULL
                    AND NOT EXISTS (SELECT 1 FROM rsi_pareto_archive a WHERE a.run_id = e.run_id AND a.split = e.split)
                  ORDER BY e.id`,
            );
            // 모르는 수치가 있는 평가는 견줄 수 없다 — DOUBLE PRECISION 열은 NaN 도 받으므로 여기서 거른다
            const points = (pending.rows as RsiEvaluationDbRow[]).map((r) => toPoint(toEvaluationRow(r))).filter((p) => Object.values(p.gains).every(Number.isFinite));
            for (const p of points) {
                const front = await tx.query(`SELECT * FROM rsi_pareto_archive WHERE context_key = $1 AND status = 'front' ORDER BY id`, [p.contextKey]);
                const { status, dominatedBy, displaced } = place((front.rows as DbRow[]).map(toEntry), p);
                if (displaced.length) {
                    await tx.query(
                        `UPDATE rsi_pareto_archive SET status = 'dominated', dominator_run = $3, left_front_at = NOW()
                          WHERE context_key = $1 AND status = 'front' AND run_id = ANY($2::text[])`,
                        [p.contextKey, displaced, p.runId],
                    );
                }
                await tx.query(
                    `INSERT INTO rsi_pareto_archive (run_id, split, candidate_id, candidate_hash, context_key, context, accuracy_gain, safety_gain, tokens_gain, latency_gain,
                        accuracy_headroom, safety_headroom, status, dominator_run)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
                    [p.runId, p.split, p.candidateId, p.candidateHash, p.contextKey, JSON.stringify(p.context), p.gains.accuracy, p.gains.safety, p.gains.tokens, p.gains.latency,
                        p.headroom.accuracy, p.headroom.safety, status, dominatedBy],
                );
            }
            return points.length;
        });
    }

    /** 이 분할의 보관 기록 — 오래된 것부터 */
    async list(split: ParetoSplit): Promise<ParetoEntry[]> {
        const r = await this.query<DbRow>('SELECT * FROM rsi_pareto_archive WHERE split = $1 ORDER BY id', [split]);
        return r.rows.map(toEntry);
    }

    /** 지금 분할 매니페스트로 잰 탐색 기록만 — 제안기에 나가는 요약의 재료라 봉인 행을 고를 길을 두지 않는다 */
    async listPilot(splitManifestHash: string): Promise<ParetoEntry[]> {
        const r = await this.query<DbRow>(`SELECT * FROM rsi_pareto_archive WHERE split = 'pilot' AND context->>'splitManifestHash' = $1 ORDER BY id`, [splitManifestHash]);
        return r.rows.map(toEntry);
    }
}
