/**
 * @module data/repositories/rsi-evidence-repository
 * @description `rsi_evidence`(242) 적재·보존 정리와, 증거로 옮길 끝난 에이전트 작업 읽기. 정규화·마스킹은 rsi/evidence-ledger 가 한다.
 */
import { EVAL_TASK_KEY_PREFIX } from '../../config/evaluation-run';
import type { EvidenceRow } from '../../rsi/evidence-types';
import { GUIDANCE_STEP_TYPE, MODEL_STEP_TYPE } from '../../rsi/guidance-note';
import type { AgentTaskStepDenial } from '../../services/agent-task/step-denial';
import { BaseRepository } from './base-repository';
import { COLLECTED } from './rsi-collection-repository';

/** 끝난 작업 한 건 — 본문(goal·result)은 읽지 않는다 */
export interface TerminalTaskRow {
    id: string;
    user_id: string | null;
    status: 'completed' | 'failed' | 'cancelled';
    model: string | null;
    error: string | null;
    failure_class: string | null;
    completion_path: string | null;
    judge_verdict: string | null;
    verification_status: string | null;
    executor: string | null;
    unattended_origin: string | null;
    completed_at: Date;
    /** 이 종료의 열쇠 — 다시 실행해 다시 끝나면 새 열쇠가 된다 */
    end_key: string;
}

export interface ToolSignalRow {
    task_id: string;
    step_type: string;
    tool_name: string | null;
    denial: AgentTaskStepDenial | null;
    /** 분류에만 쓰는 오류 글 앞부분(지침 스텝이면 그 글) — 저장하지 않는다 */
    error_head: string | null;
    created_at: Date;
}

const END_KEY_SQL = `'agent_task:' || t.id || ':' || (EXTRACT(EPOCH FROM t.completed_at) * 1000000)::bigint`;
/** 평가가 만든 작업은 사용자의 작업이 아니다 — 증거에도, 커버리지의 분모에도 넣지 않는다. starts_with() 는 PostgreSQL 11 부터라 쓰지 않는다 */
const notEvalSql = (param: string): string => `COALESCE(t.create_idempotency_key, '') NOT LIKE ${param}`;
const EVAL_TASK_KEY_PATTERN = `${EVAL_TASK_KEY_PREFIX}%`;

/** 같은 실패인지 가르는 값(SQL). 지문에는 범위가 들어 있어 저장소 범위의 것은 저장소마다 다르다 — 그런 것은 요약으로 가른다. keys 는 INSTANCE_KEYS 를 받은 인자다 */
export const FAILURE_KIND = (e: string, keys: string): string => `CASE ${e}.scope_type WHEN 'repo' THEN md5((${e}.masked_payload - ${keys}::text[])::text) ELSE ${e}.hash END`;

export class RsiEvidenceRepository extends BaseRepository {
    /** 한 문장으로, 받은 차례대로 넣는다 — 일부만 들어가는 일이 없다. 이미 있는 dedupe_key 와, 고지를 보기 전이나 수집을 꺼 둔 동안 시작한 일의 신호는 건너뛴다. */
    async insertMany(rows: readonly EvidenceRow[]): Promise<number> {
        if (rows.length === 0) return 0;
        const result = await this.query(
            `INSERT INTO rsi_evidence (ts, user_id, surface, source, signal_type, outcome, scope_type, scope_id, agent_id, model_id, task_ref, masked_payload, hash, dedupe_key)
             SELECT ts, user_id, surface, source, signal_type, outcome, scope_type, scope_id, agent_id, model_id, task_ref, masked_payload, hash, dedupe_key
               FROM jsonb_to_recordset($1::jsonb) AS r(ts timestamptz, started_at timestamptz, user_id text, surface text, source text, signal_type text, outcome text,
                    scope_type text, scope_id text, agent_id text, model_id text, task_ref text, masked_payload jsonb, hash text, dedupe_key text, seq int)
              WHERE ${COLLECTED('r.user_id', 'r.started_at')} ORDER BY r.seq
             ON CONFLICT (dedupe_key) DO NOTHING`,
            [JSON.stringify(rows.map((row, seq) => ({ ...row, seq })))],
        );
        return result.rowCount ?? 0;
    }

    /** 아직 증거로 옮기지 않은 끝난 작업 — 오래된 것부터. since 는 모으기 시작한 때로, 그 앞에 끝난 것은 읽지 않는다. 평가가 만든 작업과 수집을 끈 사용자의 작업은 뺀다(두면 넣지 못한 채 회차마다 다시 읽는다). */
    async listUnrecordedTerminalTasks(p: { lookbackHours: number; limit: number; since: Date }): Promise<TerminalTaskRow[]> {
        const result = await this.query<TerminalTaskRow>(
            `SELECT t.id, t.user_id, t.status, t.model, t.error, t.failure_class, t.completion_path, t.judge_verdict, t.verification_status,
                    t.executor, t.unattended_origin, t.completed_at, ${END_KEY_SQL} AS end_key
               FROM agent_tasks t
              WHERE t.status IN ('completed', 'failed', 'cancelled')
                AND t.completed_at > NOW() - make_interval(hours => $1) AND t.completed_at >= $4
                AND ${notEvalSql('$3')} AND ${COLLECTED('t.user_id', 't.created_at')}
                AND NOT EXISTS (SELECT 1 FROM rsi_evidence e WHERE e.dedupe_key = encode(sha256(convert_to(${END_KEY_SQL}, 'UTF8')), 'hex'))
              ORDER BY t.completed_at LIMIT $2`,
            [p.lookbackHours, p.limit, EVAL_TASK_KEY_PATTERN, p.since.toISOString()],
        );
        return result.rows;
    }

    /** 작업들의 도구 오류·거절 스텝과, 넣은 지침·쓴 모델을 적은 스텝 — 모으기 전(since)의 것과, 같은 작업이 이미 옮긴 앞선 종료까지의 스텝은 뺀다. */
    async listToolSignals(taskIds: readonly string[], since: Date): Promise<ToolSignalRow[]> {
        if (taskIds.length === 0) return [];
        const result = await this.query<ToolSignalRow>(
            `SELECT s.task_id, s.step_type, s.tool_name, s.denial, CASE WHEN s.denial IS NULL THEN LEFT(s.content, 500) END AS error_head, s.created_at
               FROM agent_task_steps s
               JOIN agent_tasks t ON t.id = s.task_id
              WHERE s.task_id = ANY($1::text[]) AND (s.step_type = ANY($2) OR (s.step_type = 'tool_result' AND (s.denial IS NOT NULL OR s.content LIKE 'Error:%')))
                AND s.created_at <= t.completed_at AND s.created_at >= $3
                AND s.created_at > COALESCE((SELECT MAX(e.ts) FROM rsi_evidence e
                                              WHERE e.task_ref = s.task_id AND e.surface = 'agent_task' AND e.signal_type = 'task_outcome'), '-infinity'::timestamptz)
              ORDER BY s.created_at`,
            [[...taskIds], [GUIDANCE_STEP_TYPE, MODEL_STEP_TYPE], since.toISOString()],
        );
        return result.rows;
    }

    /** 이 답변에 실렸던 지침의 id — 지침이 없던 답이거나 턴의 증거가 없으면 빈 목록. 다른 사람의 답은 찾지 않는다 */
    async guidanceOfAnswer(messageId: string, userId?: string): Promise<string[]> {
        const result = await this.query<{ ids: string[] }>(
            `SELECT masked_payload->'guidance_ids' AS ids FROM rsi_evidence
              WHERE surface = 'chat' AND masked_payload ? 'guidance_ids' AND masked_payload->>'message_id' = $1 AND user_id IS NOT DISTINCT FROM $2 ORDER BY id DESC LIMIT 1`, [messageId, userId ?? null]);
        return result.rows[0]?.ids ?? [];
    }

    /** 끝난 작업 가운데 결과 증거가 있는 비율의 분자·분모 — Phase 1 통과 기준(95%) 측정용. 모으지 않기로 한 작업은 분모에도 넣지 않는다 */
    async agentTaskCoverage(hours: number, since: Date | null = null): Promise<{ terminal: number; recorded: number }> {
        const result = await this.query<{ terminal: string; recorded: string }>(
            `SELECT COUNT(*)::text AS terminal,
                    COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM rsi_evidence e
                                                    WHERE e.dedupe_key = encode(sha256(convert_to(${END_KEY_SQL}, 'UTF8')), 'hex')))::text AS recorded
               FROM agent_tasks t
              WHERE t.status IN ('completed', 'failed', 'cancelled') AND t.completed_at > NOW() - make_interval(hours => $1) AND ($3::timestamptz IS NULL OR t.completed_at >= $3)
                AND ${notEvalSql('$2')} AND ${COLLECTED('t.user_id', 't.created_at')}`,
            [hours, EVAL_TASK_KEY_PATTERN, since?.toISOString() ?? null],
        );
        return { terminal: Number(result.rows[0]?.terminal ?? 0), recorded: Number(result.rows[0]?.recorded ?? 0) };
    }

    /** 정리할 것이 하나라도 있는가 — 켠 적 없는 설치에서도 답변 반응의 학습 기록이나 수집을 끈 사용자가 있으면 참이다 */
    async hasStored(): Promise<boolean> {
        const result = await this.query<{ stored: boolean }>('SELECT EXISTS (SELECT 1 FROM rsi_evidence) OR EXISTS (SELECT 1 FROM rsi_rubrics) OR EXISTS (SELECT 1 FROM rsi_manual_critiques) OR EXISTS (SELECT 1 FROM rsi_manual_checks) OR EXISTS (SELECT 1 FROM agent_feedback) OR EXISTS (SELECT 1 FROM rsi_collection_prefs WHERE NOT collecting) AS stored');
        return result.rows[0]?.stored ?? false;
    }

    /** 보존 기간이 지난 증거를 지운다. 신호 시각은 클라이언트가 정하므로 기록한 때를 기준으로 한다. 승인됐거나 적용 중인 지침의 근거만 그 지침이 끝날 때까지 남긴다 — 초안이나 끝난 지침의 근거는 남기지 않는다. */
    async purge(retentionDays: number): Promise<number> {
        const result = await this.query(
            `DELETE FROM rsi_evidence e WHERE e.recorded_at < NOW() - make_interval(days => $1)
                AND NOT EXISTS (SELECT 1 FROM rsi_rubric_evidence l JOIN rsi_candidates c ON c.rubric_id = l.rubric_id JOIN rsi_promotions p ON p.candidate_id = c.id
                                 WHERE l.evidence_id = e.id AND p.stage <> 'demoted')`, [retentionDays]);
        return result.rowCount ?? 0;
    }
}
