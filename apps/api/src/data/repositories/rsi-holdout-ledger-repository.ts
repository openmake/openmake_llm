/**
 * @module data/repositories/rsi-holdout-ledger-repository
 * @description `rsi_holdout_ledger`(244) — 봉인·앵커 케이스를 누가·언제·무슨 목적으로 읽었는지. 더하기만 한다(고치거나 지우는 함수를 두지 않는다).
 */
import { BaseRepository } from './base-repository';
import { REMEASURED } from './rsi-evaluation-repository';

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

/** 봉인·앵커를 평가로 연 실행 한 번 */
export interface HoldoutOpening {
    runId: string;
    split: 'sealed' | 'anchor';
    status: 'running' | 'completed' | 'budget_exceeded' | 'invalid';
    /** 같은 글의 후보가 연 것인가 — 공백·문장부호·표면만 다른 것도 같은 글이다 */
    sameContent: boolean;
    /** 어느 계획을 어느 모델로 — 모델군이 한 번씩 연 것을 되풀이로 세지 않는다 */
    protocolHash: string;
    modelId: string;
    /** 승격된 후보의 재평가면 그 만료일, 처음 평가면 null */
    reevaluation: string | null;
    /** 케이스를 재던 도중에 사람이 끝냈다 — 무효지만 결과를 본 것이다 */
    abandoned: boolean;
}

/** 어느 후보의 열람을 찾는가 — 같은 글이거나 같은 계보(루브릭·부모)인 것 */
export interface HoldoutLineage { contentKey: string; rubricId: string; parentVersion: string | null }

export class RsiHoldoutLedgerRepository extends BaseRepository {
    /** 한 문장으로 적는다 — 일부만 적히고 본문이 열리는 일이 없다. 같은 실행이 평가로 이미 연 케이스는 다시 적지 않는다(끊긴 뒤 이어 돌린 것이다) */
    async record(entries: readonly HoldoutExposure[]): Promise<void> {
        if (!entries.length) return;
        await this.query(
            `INSERT INTO rsi_holdout_ledger (split, case_id, case_hash, exposed_to, exposure, purpose, candidate_id, run_id)
             SELECT split, case_id, case_hash, exposed_to, exposure, purpose, candidate_id, run_id
             FROM jsonb_to_recordset($1::jsonb) AS x(split text, case_id text, case_hash text, exposed_to text, exposure text, purpose text, candidate_id text, run_id text)
             WHERE x.exposure <> 'evaluation' OR NOT EXISTS (
                SELECT 1 FROM rsi_holdout_ledger l
                 WHERE l.run_id = x.run_id AND l.split = x.split AND l.case_id = x.case_id AND l.case_hash = x.case_hash AND l.exposure = 'evaluation')`,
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

    /**
     * 같은 글이거나 같은 계보인 후보가 봉인·앵커를 연 실행 — 오래된 것부터. 케이스를 실제로 읽었는지는 이 원장이 알고,
     * 어떤 후보였고 어떻게 끝났는지는 평가 기록(rsi_evaluations 의 등록된 계획)이 안다. 열지 못하고 끝난 평가는 나오지 않는다.
     * 판정 규칙이 바뀌어 다시 재기로 한 후보의 것은 같은 글로 치지 않는다. 계보의 열람 횟수에는 그대로 센다.
     */
    async listOpenings(p: HoldoutLineage): Promise<HoldoutOpening[]> {
        const r = await this.query<{ run_id: string; split: HoldoutOpening['split']; status: HoldoutOpening['status']; same_content: boolean; protocol_hash: string; model_id: string; reevaluation: string | null; abandoned: boolean }>(
            `SELECT e.run_id, e.split, e.status, COALESCE(e.protocol->>'contentKey' = $1, FALSE) AND e.candidate_id NOT IN (${REMEASURED}) AS same_content, e.protocol_hash, e.model_id,
                    e.protocol #>> '{reevaluation,expiresAt}' AS reevaluation,
                    COALESCE(e.protocol #> '{run,abandoned}' = 'true'::jsonb, FALSE) AND jsonb_path_exists(e.case_results, '$[*] ? (@.runs > 0)') AS abandoned
               FROM rsi_evaluations e
              WHERE e.split IN ('sealed', 'anchor')
                AND (e.protocol->>'contentKey' = $1 OR e.protocol->>'rubricId' = $2 OR e.protocol->>'parentVersion' = $3)
                AND EXISTS (SELECT 1 FROM rsi_holdout_ledger l WHERE l.run_id = e.run_id AND l.split = e.split AND l.exposure = 'evaluation')
              ORDER BY e.id`,
            [p.contentKey, p.rubricId, p.parentVersion],
        );
        return r.rows.map((x) => ({
            runId: x.run_id, split: x.split, status: x.status, sameContent: x.same_content, protocolHash: x.protocol_hash, modelId: x.model_id, reevaluation: x.reevaluation, abandoned: x.abandoned,
        }));
    }

    /** 본문이 노출된 케이스 — 다음 분할에서 탐색으로 내릴 것들 */
    async listDisclosed(): Promise<string[]> {
        const r = await this.query<{ case_id: string }>(`SELECT DISTINCT case_id FROM rsi_holdout_ledger WHERE exposure = 'disclosure' ORDER BY case_id`);
        return r.rows.map((x) => x.case_id);
    }
}
