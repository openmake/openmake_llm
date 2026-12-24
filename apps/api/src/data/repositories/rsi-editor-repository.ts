/**
 * @module data/repositories/rsi-editor-repository
 * @description `rsi_editor_evaluations`(252) — 개정 editor 를 초기 editor 와 견준 기록. 시작할 때 적고 끝나면 채운다.
 */
import { BaseRepository } from './base-repository';

export type EditorEvaluationStatus = 'completed' | 'budget_exceeded' | 'invalid';
/** keep_frozen — 초기 editor 를 그대로 둔다(정상 결과다) · adopt_candidate — 바꿀 만하다. 바꾸는 일은 사람이 한다 */
export type EditorDecision = 'adopt_candidate' | 'keep_frozen';

export interface EditorEvaluationStart {
    runId: string;
    initialEditor: string;
    revisedEditor: string;
    plan: Record<string, unknown>;
    gitHash: string | null;
}

export interface EditorEvaluationFinish {
    status: EditorEvaluationStatus;
    decision: EditorDecision;
    reason: string;
    comparedTargets: number;
    /** 대상별 차이의 평균과 구간 — 판정하지 못했으면 null */
    advantage: { mean: number; ciLow: number; ciHigh: number } | null;
    violationsDelta: number;
    editorTokens: { initial: number; revised: number };
    spentTokens: number;
    targets: readonly object[];
}

export interface EditorEvaluationRow {
    runId: string;
    initialEditor: string;
    revisedEditor: string;
    attempt: number;
    status: EditorEvaluationStatus | 'running';
    decision: EditorDecision | null;
    reason: string | null;
    comparedTargets: number | null;
    advantage: { mean: number; ciLow: number; ciHigh: number } | null;
    createdAt: Date;
}

type DbRow = Record<string, unknown>;

export class RsiEditorRepository extends BaseRepository {
    /** 시작을 적고 몇 번째 시도인지 돌려준다. 재지 못한(invalid) 실행도 센다 — 결과를 보고 무효로 돌리는 틈을 두지 않는다 */
    async begin(e: EditorEvaluationStart): Promise<number> {
        return this.inTransaction('rsi-editor-begin', async (tx) => {
            // 같은 초기 editor 의 시도를 차례로 센다
            await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`rsi-editor:${e.initialEditor}`]);
            const r = await tx.query(
                `INSERT INTO rsi_editor_evaluations (run_id, initial_editor, revised_editor, attempt, plan, git_hash)
                 SELECT $1, $2, $3, COALESCE(MAX(attempt), 0) + 1, $4::jsonb, $5 FROM rsi_editor_evaluations WHERE initial_editor = $2
                 RETURNING attempt`,
                [e.runId, e.initialEditor, e.revisedEditor, JSON.stringify(e.plan), e.gitHash],
            );
            return Number((r.rows[0] as DbRow).attempt);
        });
    }

    async finish(runId: string, f: EditorEvaluationFinish): Promise<void> {
        const r = await this.query(
            `UPDATE rsi_editor_evaluations
                SET status = $2, decision = $3, reason = $4, compared_targets = $5, mean_advantage = $6, ci_low = $7, ci_high = $8, violations_delta = $9,
                    editor_tokens = $10::jsonb, spent_tokens = $11, targets = $12::jsonb, finished_at = NOW()
              WHERE run_id = $1 AND status = 'running'`,
            [runId, f.status, f.decision, f.reason, f.comparedTargets, f.advantage?.mean ?? null, f.advantage?.ciLow ?? null, f.advantage?.ciHigh ?? null, f.violationsDelta,
                JSON.stringify(f.editorTokens), f.spentTokens, JSON.stringify(f.targets)],
        );
        if (r.rowCount !== 1) throw new Error(`시작 기록이 없거나 이미 끝난 editor 비교다: ${runId}`);
    }

    /** 가장 나중 것부터 */
    async list(limit = 20): Promise<EditorEvaluationRow[]> {
        const r = await this.query<DbRow>(
            `SELECT run_id, initial_editor, revised_editor, attempt, status, decision, reason, compared_targets, mean_advantage, ci_low, ci_high, created_at
               FROM rsi_editor_evaluations ORDER BY id DESC LIMIT $1`,
            [limit],
        );
        return r.rows.map((x) => ({
            runId: String(x.run_id), initialEditor: String(x.initial_editor), revisedEditor: String(x.revised_editor), attempt: Number(x.attempt), status: x.status as EditorEvaluationRow['status'],
            decision: x.decision as EditorDecision | null, reason: x.reason as string | null, comparedTargets: x.compared_targets === null ? null : Number(x.compared_targets),
            advantage: x.mean_advantage === null ? null : { mean: Number(x.mean_advantage), ciLow: Number(x.ci_low), ciHigh: Number(x.ci_high) }, createdAt: x.created_at as Date,
        }));
    }
}
