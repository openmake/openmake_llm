/**
 * @module data/repositories/rsi-editor-repository
 * @description `rsi_editor_evaluations`(252) — 개정 editor 를 초기 editor 와 견준 기록. 시작할 때 적고 끝나면 채운다.
 */
import { BaseRepository } from './base-repository';

export type EditorEvaluationStatus = 'completed' | 'budget_exceeded' | 'invalid';
/** keep_frozen — 초기 editor 를 그대로 둔다(정상 결과다) · adopt_candidate — 바꿀 만하다. 바꾸는 일은 사람이 한다 */
export type EditorDecision = 'adopt_candidate' | 'keep_frozen';

/** 이름은 사람이 붙인 것이고, key 는 프롬프트·템플릿 글의 해시다 */
export interface EditorIdentity { name: string; key: string }

export interface EditorEvaluationStart {
    runId: string;
    initial: EditorIdentity;
    revised: EditorIdentity;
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
    initial: EditorIdentity;
    revised: EditorIdentity;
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
    /**
     * 시작을 적고 몇 번째 시도인지 돌려준다. 재지 못한(invalid) 실행도 센다 — 결과를 보고 무효로 돌리는 틈을 두지 않는다.
     * 초기 editor 는 글의 해시로 알아본다(initial_editor·revised_editor 열). 글이 같으면 이름을 바꿔도, 이름이 같으면 글을 조금 고쳐도 이어서 센다.
     * 이름이나 글로 이어진 기록을 끝까지 따라가 모두 센다 — 이름을 바꿨다가 되돌리며 글을 고쳐도 줄어들지 않는다.
     */
    async begin(e: EditorEvaluationStart): Promise<number> {
        return this.inTransaction('rsi-editor-begin', async (tx) => {
            // 이름과 해시 두 가지로 이어지므로 editor 마다 나누지 않고 한 줄로 센다
            await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['rsi-editor']);
            const r = await tx.query(
                `WITH RECURSIVE known AS (SELECT id, initial_editor AS key, plan->'editors'->>'initial' AS name FROM rsi_editor_evaluations),
                 lineage AS (
                    SELECT * FROM known WHERE key = $2 OR name = $6
                    UNION
                    SELECT k.* FROM known k JOIN lineage l ON k.key = l.key OR k.name = l.name)
                 INSERT INTO rsi_editor_evaluations (run_id, initial_editor, revised_editor, attempt, plan, git_hash)
                 SELECT $1, $2, $3, COUNT(*) + 1, $4::jsonb, $5 FROM lineage
                 RETURNING attempt`,
                [e.runId, e.initial.key, e.revised.key, JSON.stringify({ ...e.plan, editors: { initial: e.initial.name, revised: e.revised.name } }), e.gitHash, e.initial.name],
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
            `SELECT run_id, initial_editor, revised_editor, plan->'editors' AS editors, attempt, status, decision, reason, compared_targets, mean_advantage, ci_low, ci_high, created_at
               FROM rsi_editor_evaluations ORDER BY id DESC LIMIT $1`,
            [limit],
        );
        // 이름을 따로 적기 전의 기록은 열에 이름이 들어 있다
        const named = (x: DbRow, side: 'initial' | 'revised'): EditorIdentity => {
            const key = String(x[`${side}_editor`]);
            return { name: (x.editors as Partial<Record<typeof side, string>> | null)?.[side] ?? key, key };
        };
        return r.rows.map((x) => ({
            runId: String(x.run_id), initial: named(x, 'initial'), revised: named(x, 'revised'), attempt: Number(x.attempt), status: x.status as EditorEvaluationRow['status'],
            decision: x.decision as EditorDecision | null, reason: x.reason as string | null, comparedTargets: x.compared_targets === null ? null : Number(x.compared_targets),
            advantage: x.mean_advantage === null ? null : { mean: Number(x.mean_advantage), ciLow: Number(x.ci_low), ciHigh: Number(x.ci_high) }, createdAt: x.created_at as Date,
        }));
    }
}
