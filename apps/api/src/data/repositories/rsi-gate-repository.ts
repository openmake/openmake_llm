/**
 * @module data/repositories/rsi-gate-repository
 * @description `rsi_preregistrations`·`rsi_gate_reports`(248) — 봉인을 열기 전의 등록본과 게이트 판정 기록. 둘 다 더하기만 하고 고치지 않는다.
 */
import { JUDGEABLE_STATUSES } from '../../rsi/candidate-types';
import type { GateInput, GateReport, Preregistration } from '../../rsi/gate';
import { BaseRepository } from './base-repository';
import { isRegisteredModelRow, RsiEvaluationRepository } from './rsi-evaluation-repository';
import { RsiHoldoutLedgerRepository } from './rsi-holdout-ledger-repository';

/** 판정이 후보를 옮기는 상태 — 보류는 그대로 둔다. 승인된 상태로 옮기는 값은 없다 */
const NEXT_STATUS: Record<GateReport['verdict'], 'gated' | 'rejected' | null> = { pass: 'gated', review: 'gated', reject: 'rejected', hold: null };

export class RsiGateRepository extends BaseRepository {
    /**
     * 사전 등록. 후보마다 한 번이고 고칠 수 없다 — 이미 있거나, 후보가 없거나, 결정된 후보면 false.
     * 등록 시각은 DB 가 정하고, 후보의 내용 해시는 지금 표에 있는 값을 쓴다.
     */
    async register(candidateId: string, r: Omit<Preregistration, 'candidateHash' | 'registeredAt'>, registeredBy: 'admin' | 'scheduler'): Promise<boolean> {
        const result = await this.query(
            `INSERT INTO rsi_preregistrations (candidate_id, candidate_hash, registration, registered_by)
             SELECT id, candidate_hash, $2::jsonb, $3 FROM rsi_candidates WHERE id = $1 AND status = ANY($4::text[])
             ON CONFLICT (candidate_id) DO NOTHING RETURNING id`,
            [candidateId, JSON.stringify(r), registeredBy, [...JUDGEABLE_STATUSES]],
        );
        return result.rows.length > 0;
    }

    async getRegistration(candidateId: string): Promise<Preregistration | null> {
        const result = await this.query<{ candidate_hash: string; registration: Omit<Preregistration, 'candidateHash' | 'registeredAt'>; registered_at: Date }>(
            'SELECT candidate_hash, registration, registered_at FROM rsi_preregistrations WHERE candidate_id = $1',
            [candidateId],
        );
        const row = result.rows[0];
        return row ? { ...row.registration, candidateHash: row.candidate_hash, registeredAt: row.registered_at.toISOString() } : null;
    }

    /**
     * 이 후보의 평가 기록(오래된 것부터)과 노출 기록. 다른 후보로 적힌 평가는 같은 글을 쟀어도 넣지 않는다.
     * 모델군으로 잰 후보는 등록한 모델의 기록과 실행만 넣는다 — 다른 모델이 한 번씩 연 것을 봉인을 되풀이해 연 것으로 세지 않는다.
     */
    async getEvidence(candidateId: string): Promise<Pick<GateInput, 'evaluations' | 'ledger'>> {
        const evaluations = new RsiEvaluationRepository(this.pool);
        const [hashes, runs, disclosedCases] = await Promise.all([
            this.query<{ candidate_hash: string }>('SELECT DISTINCT candidate_hash FROM rsi_evaluations WHERE candidate_id = $1', [candidateId]),
            this.query<{ run_id: string }>(`SELECT DISTINCT run_id FROM rsi_holdout_ledger WHERE candidate_id = $1 AND split = 'sealed' AND run_id IS NOT NULL`, [candidateId]),
            new RsiHoldoutLedgerRepository(this.pool).listDisclosed(),
        ]);
        const own = (await Promise.all(hashes.rows.map((h) => evaluations.listByCandidate(h.candidate_hash)))).flat().filter((r) => r.candidateId === candidateId);
        const otherModelRuns = new Set(own.filter((r) => !isRegisteredModelRow(r)).map((r) => r.runId));
        return {
            evaluations: own.filter(isRegisteredModelRow).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)),
            ledger: { disclosedCases, sealedRunIds: runs.rows.map((r) => r.run_id).filter((id) => !otherModelRuns.has(id)) },
        };
    }

    /** 판정을 남기고 후보의 상태를 함께 옮긴다. 그사이 상태가 바뀌었으면 아무것도 하지 않고 false. */
    async record(p: { candidateId: string; report: GateReport; ring0Hash: string | null }): Promise<boolean> {
        const result = await this.query(
            `WITH c AS (
                UPDATE rsi_candidates SET status = COALESCE($2, status), updated_at = NOW()
                 WHERE id = $1 AND status = ANY($3::text[]) RETURNING id, candidate_hash)
             INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report)
             SELECT id, candidate_hash, $4, $5, $6, $7::jsonb FROM c RETURNING id`,
            [p.candidateId, NEXT_STATUS[p.report.verdict], [...JUDGEABLE_STATUSES], p.report.verdict, p.report.version, p.ring0Hash, JSON.stringify(p.report)],
        );
        return result.rows.length > 0;
    }

    /** 후보의 판정 기록 — 최근 것부터 */
    async listReports(candidateId: string, limit: number): Promise<Array<{ id: string; verdict: GateReport['verdict']; ring0_hash: string | null; report: GateReport; created_at: Date }>> {
        const result = await this.query<{ id: string; verdict: GateReport['verdict']; ring0_hash: string | null; report: GateReport; created_at: Date }>(
            'SELECT id::text, verdict, ring0_hash, report, created_at FROM rsi_gate_reports WHERE candidate_id = $1 ORDER BY id DESC LIMIT $2',
            [candidateId, limit],
        );
        return result.rows;
    }
}
