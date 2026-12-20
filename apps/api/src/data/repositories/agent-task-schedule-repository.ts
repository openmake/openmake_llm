/**
 * @module data/repositories/agent-task-schedule-repository
 * @description `agent_task_schedules` 테이블 데이터 접근 (Phase 3-A 스케줄 트리거).
 *
 * 반복 실행 정의(cron/interval)의 CRUD + 스케줄러용 due 조회·실행 결과 반영.
 * ArtifactExecutionRepository 처럼 unified-database facade 없이 직접 사용한다
 * (getPool() 주입 — 신규 테이블의 facade 팽창 회피).
 */
import { BaseRepository } from './base-repository';

export interface AgentTaskSchedule {
    id: string;
    user_id?: string;
    goal: string;
    cron?: string | null;
    interval_seconds?: number | null;
    max_turns: number;
    enabled: boolean;
    next_run_at: string;
    last_run_at?: string | null;
    last_task_id?: string | null;
    consecutive_failures: number;
    /** 마지막 실행 실패의 오류 서명(181) — 같은 서명이면 종료 알림을 다시 보내지 않는다. */
    last_failure_signature?: string | null;
    /** 자동으로 꺼진 사유(181). 다시 켜면 지운다. */
    disabled_reason?: string | null;
    /** 모델 미도달 재실행 예정 시각(181) — 지나면 정규 발화와 별개로 한 번 더 돈다. */
    retry_at?: string | null;
    /** 이번 정규 발화에서 쓴 재실행 횟수(181). */
    retry_attempt?: number;
    /** 설정 시 완료 산출물을 정적 공개 경로(<slug>/latest.html)로 게시. NULL 이면 게시 안 함.
     *  스케줄 하나만 쓴다(224 — 대소문자 무시 유일 인덱스). API 로 정하는 경로는 없다(관리자 SQL). */
    publish_slug?: string | null;
    created_at: string;
    updated_at: string;
}

export class AgentTaskScheduleRepository extends BaseRepository {
    async create(params: {
        id: string;
        userId: string;
        goal: string;
        cron?: string | null;
        intervalSeconds?: number | null;
        maxTurns: number;
        nextRunAtMs: number;
        /** 미지정이면 활성 — 호출자가 false 를 주면 꺼진 채로 만든다 */
        enabled?: boolean;
    }): Promise<void> {
        await this.query(
            `INSERT INTO agent_task_schedules
                (id, user_id, goal, cron, interval_seconds, max_turns, next_run_at, enabled)
             VALUES ($1, $2, $3, $4, $5, $6, to_timestamp($7), $8)`,
            [params.id, params.userId, params.goal, params.cron ?? null,
             params.intervalSeconds ?? null, params.maxTurns, params.nextRunAtMs / 1000,
             params.enabled ?? true],
        );
    }

    async get(id: string): Promise<AgentTaskSchedule | undefined> {
        const r = await this.query<AgentTaskSchedule>('SELECT * FROM agent_task_schedules WHERE id = $1', [id]);
        return r.rows[0];
    }

    async listByUser(userId: string): Promise<AgentTaskSchedule[]> {
        const r = await this.query<AgentTaskSchedule>(
            'SELECT * FROM agent_task_schedules WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
        return r.rows;
    }

    /** 전체 스케줄 목록 (admin 조회) — 소유자 이메일·최근 task 상태 포함. */
    async listAllWithOwner(): Promise<Array<AgentTaskSchedule & {
        owner_email: string | null;
        last_task_status: string | null;
        last_task_error: string | null;
    }>> {
        const r = await this.query<AgentTaskSchedule & {
            owner_email: string | null;
            last_task_status: string | null;
            last_task_error: string | null;
        }>(
            `SELECT s.*, u.email AS owner_email, t.status AS last_task_status, t.error AS last_task_error
             FROM agent_task_schedules s
             LEFT JOIN users u ON u.id = s.user_id
             LEFT JOIN agent_tasks t ON t.id = s.last_task_id
             ORDER BY s.created_at DESC`,
        );
        return r.rows;
    }

    async countByUser(userId: string): Promise<number> {
        const r = await this.query<{ count: string }>(
            'SELECT COUNT(*)::text AS count FROM agent_task_schedules WHERE user_id = $1', [userId]);
        return parseInt(r.rows[0]?.count ?? '0', 10);
    }

    /** 실행 대상 — enabled + next_run_at 또는 재실행 시각(retry_at)이 지난 스케줄. */
    async getDue(nowMs: number): Promise<AgentTaskSchedule[]> {
        const r = await this.query<AgentTaskSchedule>(
            `SELECT * FROM agent_task_schedules WHERE enabled = true
               AND (next_run_at <= to_timestamp($1) OR retry_at <= to_timestamp($1)) ORDER BY next_run_at ASC`,
            [nowMs / 1000]);
        return r.rows;
    }

    /** enabled 토글 + 필드 갱신(부분). */
    async update(id: string, updates: {
        goal?: string;
        cron?: string | null;
        intervalSeconds?: number | null;
        maxTurns?: number;
        enabled?: boolean;
        nextRunAtMs?: number;
    }): Promise<void> {
        const sets: string[] = ['updated_at = NOW()'];
        const params: unknown[] = [];
        let i = 1;
        if (updates.goal !== undefined) { sets.push(`goal = $${i++}`); params.push(updates.goal); }
        if (updates.cron !== undefined) { sets.push(`cron = $${i++}`); params.push(updates.cron); }
        if (updates.intervalSeconds !== undefined) { sets.push(`interval_seconds = $${i++}`); params.push(updates.intervalSeconds); }
        if (updates.maxTurns !== undefined) { sets.push(`max_turns = $${i++}`); params.push(updates.maxTurns); }
        if (updates.enabled !== undefined) { sets.push(`enabled = $${i++}`); params.push(updates.enabled); }
        // 다시 켜면 실패 기록을 지운다 — 남겨 두면 다음 실패 한 번에 다시 꺼진다.
        if (updates.enabled === true) sets.push('consecutive_failures = 0', 'last_failure_signature = NULL', 'disabled_reason = NULL', 'retry_at = NULL', 'retry_attempt = 0');
        if (updates.nextRunAtMs !== undefined) { sets.push(`next_run_at = to_timestamp($${i++})`); params.push(updates.nextRunAtMs / 1000); }
        params.push(id);
        await this.query(`UPDATE agent_task_schedules SET ${sets.join(', ')} WHERE id = $${i}`, params as never[]);
    }

    /** 제출 성공 반영 — next_run_at 갱신 + last_run/last_task 기록 + 연속실패 리셋.
     *  nextRunAtMs=null(무효 표현식 등)이면 비활성화.
     *  resetFailures=false: 연속 실패를 실행 결과로 세는 경우(schedule-outcome) — 제출만으로는 풀지 않는다. */
    async markRun(id: string, nextRunAtMs: number | null, taskId: string, resetFailures = true): Promise<void> {
        const failures = resetFailures ? 'consecutive_failures = 0, ' : '';
        if (nextRunAtMs === null) {
            await this.query(
                `UPDATE agent_task_schedules SET enabled = false, last_run_at = NOW(),
                    last_task_id = $2, retry_at = NULL, ${failures}updated_at = NOW() WHERE id = $1`,
                [id, taskId]);
            return;
        }
        await this.query(
            `UPDATE agent_task_schedules SET next_run_at = to_timestamp($2), last_run_at = NOW(),
                last_task_id = $3, retry_at = NULL, ${failures}updated_at = NOW() WHERE id = $1`,
            [id, nextRunAtMs / 1000, taskId]);
    }

    /** 실행 성공 반영(181) — 연속 실패와 오류 서명을 푼다. */
    async recordRunSuccess(id: string): Promise<void> {
        await this.query(
            'UPDATE agent_task_schedules SET consecutive_failures = 0, last_failure_signature = NULL, retry_at = NULL, retry_attempt = 0, updated_at = NOW() WHERE id = $1', [id]);
    }

    /** 실행 실패 반영(181) — 연속 실패 횟수·오류 서명을 남기고, disable 이면 사유와 함께 끈다. */
    async recordRunFailure(id: string, p: { failures: number; signature: string; disable: boolean; reason: string | null }): Promise<void> {
        await this.query(
            `UPDATE agent_task_schedules SET consecutive_failures = $2, last_failure_signature = $3,
                enabled = CASE WHEN $4 THEN false ELSE enabled END,
                disabled_reason = CASE WHEN $4 THEN $5 ELSE disabled_reason END,
                retry_at = NULL, retry_attempt = 0, updated_at = NOW()
             WHERE id = $1`,
            [id, p.failures, p.signature, p.disable, p.reason]);
    }

    /** 모델 미도달 재실행 예약(181) — 연속 실패는 건드리지 않는다. */
    async scheduleRetry(id: string, retryAtMs: number, attempt: number): Promise<void> {
        await this.query(
            'UPDATE agent_task_schedules SET retry_at = to_timestamp($2), retry_attempt = $3, updated_at = NOW() WHERE id = $1',
            [id, retryAtMs / 1000, attempt]);
    }

    /** 실행 실패 반영 — 연속실패 +1, 임계 도달 시 비활성. next_run_at 은 갱신해 무한 재시도 방지. */
    async markFailure(id: string, nextRunAtMs: number | null, disableThreshold: number): Promise<void> {
        await this.query(
            `UPDATE agent_task_schedules SET
                consecutive_failures = consecutive_failures + 1,
                enabled = (consecutive_failures + 1 < $2),
                next_run_at = COALESCE(to_timestamp($3), next_run_at),
                retry_at = NULL,
                updated_at = NOW()
             WHERE id = $1`,
            [id, disableThreshold, nextRunAtMs === null ? null : nextRunAtMs / 1000]);
    }

    async delete(id: string): Promise<void> {
        await this.query('DELETE FROM agent_task_schedules WHERE id = $1', [id]);
        // 이력도 정리(068 은 FK 없이 append-only — 스케줄 삭제 시 함께 비운다).
        await this.query('DELETE FROM agent_task_schedule_runs WHERE schedule_id = $1', [id])
            .catch(() => { /* 068 미적용 배포 호환 */ });
    }

    /** 발화 이력 기록(6-2) — tick 1회 발화당 1행. 기록 실패는 발화를 막지 않는다(호출부 catch). */
    /** 발화를 건너뛴다(이전 실행 진행 중) — next_run_at 만 민다. 연속 실패·last_task 는 건드리지 않는다. */
    async markSkipped(id: string, nextRunAtMs: number | null): Promise<void> {
        if (nextRunAtMs === null) return;
        await this.query('UPDATE agent_task_schedules SET next_run_at = to_timestamp($2), retry_at = NULL, updated_at = NOW() WHERE id = $1', [id, nextRunAtMs / 1000]);
    }

    /**
     * 이 작업이 예약의 최신 실행이 아닌가 — 그 뒤 다른 발화가 작업을 만들고 기록했다(last_task_id 가 다른 작업이고 마지막 발화가 이 작업보다 나중).
     * 발화 기록(markRun) 전에 끝난 처음 실행은 last_task_id 가 앞 작업이지만 마지막 발화가 이 작업보다 앞이라 최신으로 본다. 건너뛴 발화는
     * 두 칸을 바꾸지 않는다. 이어가기 후속(188)은 체인 루트(발화가 만든 작업)로 본다. 작업·예약이 없으면 false. 시각은 DB 시계끼리 비교한다.
     */
    async isSupersededRun(scheduleId: string, taskId: string): Promise<boolean> {
        const r = await this.query<{ superseded: boolean | null }>(
            `SELECT (s.last_task_id IS DISTINCT FROM root.id AND s.last_run_at > root.created_at) AS superseded
               FROM agent_task_schedules s
               JOIN agent_tasks t ON t.id = $2
               JOIN agent_tasks root ON root.id = COALESCE(t.chain_root_task_id, t.id)
              WHERE s.id = $1`,
            [scheduleId, taskId]);
        return r.rows[0]?.superseded === true;
    }

    /** 이전 실행 작업의 상태 — 겹침 판단용. 작업이 없으면 null. */
    async getLastTaskState(taskId: string | null | undefined): Promise<{ status: string; updatedAt: Date } | null> {
        if (!taskId) return null;
        const r = await this.query<{ status: string; updated_at: Date }>('SELECT status, updated_at FROM agent_tasks WHERE id = $1', [taskId]);
        return r.rows[0] ? { status: r.rows[0].status, updatedAt: r.rows[0].updated_at } : null;
    }

    async recordRun(p: { scheduleId: string; userId?: string; taskId?: string; outcome: 'fired' | 'error' | 'skipped'; error?: string }): Promise<void> {
        await this.query(
            `INSERT INTO agent_task_schedule_runs (schedule_id, user_id, task_id, outcome, error)
             VALUES ($1, $2, $3, $4, $5)`,
            [p.scheduleId, p.userId ?? null, p.taskId ?? null, p.outcome, p.error ?? null],
        );
    }

    /** 발화 이력 조회(최신순, 6-2). */
    async listRuns(scheduleId: string, limit = 20): Promise<Array<{
        id: number; schedule_id: string; task_id?: string | null; outcome: string; error?: string | null; created_at: string;
    }>> {
        const r = await this.query<{ id: number; schedule_id: string; task_id?: string | null; outcome: string; error?: string | null; created_at: string }>(
            `SELECT id, schedule_id, task_id, outcome, error, created_at
             FROM agent_task_schedule_runs WHERE schedule_id = $1 ORDER BY created_at DESC LIMIT $2`,
            [scheduleId, limit],
        );
        return r.rows;
    }
}
