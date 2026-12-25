/**
 * @module data/repositories/rsi-rejection-repository
 * @description `rsi_rejections`(247) — 물린 후보의 해시와 이유. 같은 제안이 다시 올라오지 않게 한다.
 */
import type { CandidateContent } from '../../rsi/candidate-types';
import { BaseRepository } from './base-repository';

export const REJECTION_STAGES = ['critic', 'gate', 'admin', 'canary', 'expiry'] as const;
export type RejectionStage = (typeof REJECTION_STAGES)[number];

export interface RejectionRecord extends Pick<CandidateContent, 'kind' | 'surface' | 'scopeType' | 'scopeId'> {
    candidateHash: string;
    stage: RejectionStage;
    reasons: readonly string[];
    rubricId: string | null;
    snapshot: Record<string, unknown>;
}

export interface RejectionRow {
    id: string;
    candidate_hash: string;
    stage: RejectionStage;
    reasons: string[];
    rubric_id: string | null;
    kind: string;
    surface: string;
    scope_type: string;
    scope_id: string;
    gate_snapshot: Record<string, unknown>;
    created_at: Date;
}

export class RsiRejectionRepository extends BaseRepository {
    /** 이 해시 가운데 하나라도 물린 적이 있는가 — 같은 글의 해시가 둘일 수 있다(rsi/candidate-types 의 rejectionHashes) */
    async has(candidateHashes: readonly string[]): Promise<boolean> {
        return (await this.query('SELECT 1 FROM rsi_rejections WHERE candidate_hash = ANY($1::text[]) LIMIT 1', [[...candidateHashes]])).rows.length > 0;
    }

    /** 이미 있으면 먼저 남은 이유를 지킨다. */
    async record(r: RejectionRecord): Promise<void> {
        await this.query(
            `INSERT INTO rsi_rejections (candidate_hash, stage, reasons, rubric_id, kind, surface, scope_type, scope_id, gate_snapshot)
             VALUES ($1, $2, $3::text[], $4, $5, $6, $7, $8, $9::jsonb) ON CONFLICT (candidate_hash) DO NOTHING`,
            [r.candidateHash, r.stage, [...r.reasons], r.rubricId, r.kind, r.surface, r.scopeType, r.scopeId, JSON.stringify(r.snapshot)],
        );
    }

    /** 오래된 행의 자세한 기록을 줄인다 — 해시·단계·이유와 사람이 적은 사유는 남으므로 같은 제안은 계속 막힌다. 줄인 행 수를 돌려준다 */
    async compact(detailDays: number, batch: number): Promise<number> {
        const result = await this.query(
            `UPDATE rsi_rejections SET gate_snapshot = jsonb_strip_nulls(jsonb_build_object('compacted', TRUE, 'note', gate_snapshot->'note'))
              WHERE id IN (SELECT id FROM rsi_rejections WHERE created_at < NOW() - make_interval(days => $1) AND NOT gate_snapshot ? 'compacted' ORDER BY id LIMIT $2)`, [detailDays, batch]);
        return result.rowCount ?? 0;
    }

    async list(limit: number): Promise<RejectionRow[]> {
        const result = await this.query<RejectionRow>(
            `SELECT id::text, candidate_hash, stage, reasons, rubric_id::text, kind, surface, scope_type, scope_id, gate_snapshot, created_at
               FROM rsi_rejections ORDER BY created_at DESC, id DESC LIMIT $1`,
            [limit],
        );
        return result.rows;
    }
}
