/**
 * @module data/repositories/rsi-holdout-ledger-repository
 * @description `rsi_holdout_ledger`(244) — 봉인·앵커 케이스를 누가·언제·무슨 목적으로 읽었는지. 더하기만 한다(고치거나 지우는 함수를 두지 않는다).
 */
import { BaseRepository } from './base-repository';

export interface HoldoutExposure {
    split: 'sealed' | 'anchor';
    /** 분할 매니페스트의 키(`<dataset>:<caseId>`) */
    caseId: string;
    caseHash: string;
    exposedTo: string;
    exposure: 'evaluation' | 'disclosure';
    purpose: string;
    candidateId?: string | null;
    runId?: string | null;
}

export interface HoldoutExposureSummary {
    caseId: string;
    /** 본문이 평가기 밖으로 나간 횟수 — 1 이상이면 다음 분할에서 교체한다 */
    disclosures: number;
    /** 평가에 쓰인 횟수(실행 단위) — 많이 쓸수록 봉인 점수에 맞춰진다 */
    evaluations: number;
    lastExposedAt: string;
}

export class RsiHoldoutLedgerRepository extends BaseRepository {
    /** 한 문장으로 적는다 — 일부만 적히고 본문이 열리는 일이 없다 */
    async record(entries: readonly HoldoutExposure[]): Promise<void> {
        if (!entries.length) return;
        await this.query(
            `INSERT INTO rsi_holdout_ledger (split, case_id, case_hash, exposed_to, exposure, purpose, candidate_id, run_id)
             SELECT split, case_id, case_hash, exposed_to, exposure, purpose, candidate_id, run_id
             FROM jsonb_to_recordset($1::jsonb) AS x(split text, case_id text, case_hash text, exposed_to text, exposure text, purpose text, candidate_id text, run_id text)`,
            [JSON.stringify(entries.map((e) => ({
                split: e.split, case_id: e.caseId, case_hash: e.caseHash, exposed_to: e.exposedTo, exposure: e.exposure, purpose: e.purpose,
                candidate_id: e.candidateId ?? null, run_id: e.runId ?? null,
            })))],
        );
    }

    /** 케이스별 노출 요약 — 본문이 노출된 것 먼저 */
    async summarize(): Promise<HoldoutExposureSummary[]> {
        const r = await this.query<{ case_id: string; disclosures: string; evaluations: string; last_exposed_at: Date }>(
            `SELECT case_id,
                    COUNT(*) FILTER (WHERE exposure = 'disclosure') AS disclosures,
                    COUNT(DISTINCT COALESCE(run_id, id::text)) FILTER (WHERE exposure = 'evaluation') AS evaluations,
                    MAX(exposed_at) AS last_exposed_at
             FROM rsi_holdout_ledger GROUP BY case_id
             ORDER BY COUNT(*) FILTER (WHERE exposure = 'disclosure') DESC, case_id`,
        );
        return r.rows.map((x) => ({ caseId: x.case_id, disclosures: Number(x.disclosures), evaluations: Number(x.evaluations), lastExposedAt: x.last_exposed_at.toISOString() }));
    }

    /** 본문이 노출된 케이스 — 다음 분할에서 탐색으로 내릴 것들 */
    async listDisclosed(): Promise<string[]> {
        const r = await this.query<{ case_id: string }>(`SELECT DISTINCT case_id FROM rsi_holdout_ledger WHERE exposure = 'disclosure' ORDER BY case_id`);
        return r.rows.map((x) => x.case_id);
    }
}
