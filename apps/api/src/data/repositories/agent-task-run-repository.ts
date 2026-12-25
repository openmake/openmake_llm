/**
 * 에이전트 작업 실행 시작 claim(2026-10-09 점검 ①) — 라우트 /execute·/resume 가 디스패치 직전에 부른다.
 * 주차·부팅 복구 claim 은 agent-task-repository 에 있다(파일 크기 가드로 나눴다).
 *
 * @module data/repositories/agent-task-run-repository
 */
import { BaseRepository } from './base-repository';
import { classifyAgentTaskFailure } from '../../config/agent-task-failure-class';
import { LOCAL_BRIDGE } from '../../config/local-bridge';
import { reclaimableOrphanSql } from './agent-task-lease-sql';
import { withTransitionEventSql } from './agent-task-event-sql';
import { lockActiveTaskOwner } from '../active-account-lock';

/** claimForExecute 가 잡은 실행 시작 claim — 디스패치가 거절되면 revertClaim 이 이것으로 되돌린다. */
export interface ExecuteClaim {
    /** claim 직전 상태(pending/failed/cancelled) */
    prev: string;
    /** claim 이 남긴 updated_at(문자열 그대로 — 마이크로초 보존). 되돌릴 때 "그 뒤로 아무도 안 건드림"의 조건 */
    claimedAt: string;
    /** claim 이 지운 이전 종료 기록 — 새 실행에 이전 실행의 error·분류·종료 시각이 남아 보이지 않게 지우고, 되돌릴 때 복원한다(completedAt 은 문자열 그대로) */
    ended: { error: string | null; failureClass: string | null; completedAt: string | null };
    /** 처음부터 재실행(execute) claim 이 지운 값 — resume claim 은 지우지 않으므로 없다 */
    reset?: { progress: number; checkpoint: unknown | null };
}

/**
 * 종료로 끊겨 부팅 복구가 되살릴 작업의 판정 SQL — failed('server restarted') 이고, 끊긴 지 holdParam(ms) 이 안 됐고,
 * boot-recovery recoverTask 가 되살리는 조건(체크포인트에 대화가 있음)을 채운 행. 종료 알림 점검이 이 행을 건너뛴다:
 * 정상 종료(shutdown-drain)와 비정상 종료(부팅의 좀비 정리, data/models/interrupted-work)가 남긴 알림 표식은 복구보다 먼저 읽힐 수 있다
 * (종료 직전의 주기 점검, 다른 서버의 점검). 복구가 claim·주차하면 종료 상태가 아니게 되어 대상에서 빠지고, 복구가 오지 않으면
 * 시간이 지난 뒤 알린다. 되살리지 못하는 행(체크포인트 없음)은 해당하지 않아 종전대로 바로 알린다.
 * 로컬 기기 작업은 기기 대기를 쓸 때만 되살린다(기기 대기로 주차) — localRecoverable 이 false 면 종전대로 뺀다.
 */
export function recoverableRestartCondition(holdParam: string, localRecoverable: boolean = LOCAL_BRIDGE.ENABLED && LOCAL_BRIDGE.DEVICE_WAIT_ENABLED): string {
    // (하네스 R1) 체크포인트가 없어도 아무것도 실행하지 않은 작업은 복구가 처음부터 다시 실행한다 — 그 행도 보류한다
    return `(status = 'failed' AND error = 'server restarted' AND completed_at > NOW() - (${holdParam}::bigint * INTERVAL '1 millisecond')${localRecoverable ? '' : `
             AND executor IS DISTINCT FROM 'local'`}
             AND (CASE WHEN jsonb_typeof(checkpoint->'conversation') = 'array' THEN jsonb_array_length(checkpoint->'conversation') > 0 ELSE FALSE END
                  OR ${nothingExecutedSql('agent_tasks.id', 'agent_tasks.in_flight_tool_call_id')}))`;
}

/**
 * 아무것도 실행하지 않은 작업의 판정 SQL(하네스 R1) — 도구 결과 스텝·실행 중 표식·실행 영수증(끝난 것 포함 — 영수증을 닫은 뒤
 * 도구 결과 스텝을 쓰기 전에 죽을 수 있다)이 모두 없다.
 * 도구는 실행 전에 체크포인트(MIDTURN)를, 부작용 도구는 실행 직전에 실행 중 표식·영수증을 남기므로(fail-closed), 체크포인트 없이
 * 끊긴 작업이 이 조건을 채우면 샌드박스 준비·첫 모델 호출 중에 끊긴 것이다 — 처음부터 다시 실행해도 부작용이 겹치지 않는다.
 * 부팅 복구(hasExecutionTrace)와 종료 알림 보류(recoverableRestartCondition)가 같은 조건을 쓴다.
 */
export function nothingExecutedSql(idExpr: string, inFlightExpr: string): string {
    return `(${inFlightExpr} IS NULL
             AND NOT EXISTS (SELECT 1 FROM agent_task_steps s WHERE s.task_id = ${idExpr}
                             AND (s.tool_call_id IS NOT NULL OR s.step_type = 'tool_result'))
             AND NOT EXISTS (SELECT 1 FROM agent_task_tool_receipts r WHERE r.task_id = ${idExpr}))`;
}

/** 진행 없이 되풀이된 자동 복구를 멈춘 작업의 error 코드 — config/agent-task-failure-class 에서 interrupted 로 분류 */
export const AGENT_TASK_RECOVERY_LIMIT_ERROR = 'recovery_limit';
/** 복구 claim 이 남기는 이벤트 사유 — agent-task-repository.claimAgentTaskForRecovery 가 쓰는 문구와 같아야 한다 */
export const RECOVERY_CLAIM_REASON = 'boot recovery claim';
/** 복구 횟수를 처음부터 다시 세게 하는 이벤트 — 이전 중단, 사용자의 재실행·이어하기 */
export const RECOVERY_COUNT_RESET_REASONS: readonly string[] = [AGENT_TASK_RECOVERY_LIMIT_ERROR, 'execute claim', 'resume claim'];

interface ClaimedRow {
    prev: string;
    claimed_at: string;
    prev_error?: string | null;
    prev_failure_class?: string | null;
    prev_completed_at?: string | null;
    prev_progress?: number;
    prev_checkpoint?: unknown;
}

export class AgentTaskRunRepository extends BaseRepository {
    /**
     * 실행 시작 claim(2026-10-09 점검 ①) — /execute·/resume 가 디스패치 직전에 부른다. pending/failed/cancelled 에서만
     * 'queued'(디스패치 접수) 로 원자 전이해 같은 작업의 두 번째 요청은 0행 → 호출부가 400. 서비스가 running 으로
     * 올리기 전 창에서도 재claim 이 막히고, 그 창에서 죽어도 부팅 복구가 queued 행을 집는다. 큐가 실제로 대기시키면
     * dispatchAgentTask 의 queued 갱신은 no-op 이다.
     *
     * resetProgress(처음부터 재실행)는 같은 문장에서 이전 체크포인트도 지운다 — 남겨 두면 서비스가 시작하기 전에 서버가
     * 재시작했을 때 부팅 복구(boot-recovery recoverTask)가 queued 행을 이전 실행의 이어하기로 처리한다. resume claim 은 그대로 둔다.
     *
     * 이전 종료 기록(error·failure_class·completed_at)은 두 claim 모두 여기서 지운다 — 서비스가 running 으로 올릴 때는 failure_class 만
     * 지워져(updateAgentTask), 취소된 작업을 다시 실행하면 running 인데 error='aborted' 가 그대로 조회됐다.
     *
     * 같은 트랜잭션에서 주인의 계정을 먼저 잠근다 — 계정을 닫으며 취소한 작업을 그 직전에 인증된 요청이 되살리지 못하게(data/active-account-lock).
     * @throws AccountInactiveError 주인의 계정이 꺼졌을 때
     */
    async claimForExecute(taskId: string, opts: { resetProgress: boolean; reason: 'execute claim' | 'resume claim' }): Promise<ExecuteClaim | null> {
        const sql = `UPDATE agent_tasks t SET status = 'queued', error = NULL, failure_class = NULL, completed_at = NULL, updated_at = NOW()${opts.resetProgress ? ', progress = 0, checkpoint = NULL' : ''}
             FROM (SELECT id, status AS prev, error AS prev_error, failure_class AS prev_failure_class, completed_at::text AS prev_completed_at,
                          progress AS prev_progress, checkpoint AS prev_checkpoint FROM agent_tasks WHERE id = $1 FOR UPDATE) o
             WHERE t.id = o.id AND o.prev IN ('pending', 'failed', 'cancelled')
             RETURNING o.prev, t.updated_at::text AS claimed_at, o.prev_error, o.prev_failure_class, o.prev_completed_at${opts.resetProgress ? ', o.prev_progress, o.prev_checkpoint' : ''}`;
        const row = await this.inTransaction('claimForExecute', async (tx) => {
            await lockActiveTaskOwner(tx, taskId);
            return (await tx.query(sql, [taskId])).rows[0] as ClaimedRow | undefined;
        });
        if (!row) return null;
        // 전이 이벤트(124) — agent-task-repository.recordEvent 와 같은 fail-open 1행
        await this.recordEvent(taskId, row.prev, 'queued', opts.reason);
        return {
            prev: row.prev,
            claimedAt: row.claimed_at,
            ended: { error: row.prev_error ?? null, failureClass: row.prev_failure_class ?? null, completedAt: row.prev_completed_at ?? null },
            ...(opts.resetProgress ? { reset: { progress: row.prev_progress ?? 0, checkpoint: row.prev_checkpoint ?? null } } : {}),
        };
    }

    /**
     * 실행 시작 claim 되돌리기 — claim 뒤 디스패치가 거절됐을 때(이전 실행의 종료 정리가 끝나기 전 재시도 → 큐 'duplicate').
     * 그대로 두면 실행·대기 항목이 없는 queued 행이 남는다. 내 claim 그대로일 때만(status 가 아직 queued 이고 updated_at 이
     * claim 시각과 같음) 이전 상태·종료 기록·진행률·체크포인트로 복원한다 — 그 사이 취소·다른 claim·복구가 끼었으면 0행(false)이고 건드리지 않는다.
     */
    async revertClaim(taskId: string, claim: ExecuteClaim): Promise<boolean> {
        const r = await this.query(
            `UPDATE agent_tasks SET status = $2, error = $4, failure_class = $5, completed_at = $6, updated_at = NOW()${claim.reset ? ', progress = $7, checkpoint = $8::jsonb' : ''}
             WHERE id = $1 AND status = 'queued' AND updated_at::text = $3`,
            [taskId, claim.prev, claim.claimedAt, claim.ended.error, claim.ended.failureClass, claim.ended.completedAt, ...(claim.reset ? [claim.reset.progress, claim.reset.checkpoint === null ? null : JSON.stringify(claim.reset.checkpoint)] : [])],
        );
        if ((r.rowCount ?? 0) === 0) return false;
        await this.recordEvent(taskId, 'queued', claim.prev, 'claim reverted');
        return true;
    }

    /**
     * 시작하지 못한 claim 닫기 — claim(라우트 queued·복구/주차 재개 pending) 뒤 이 프로세스가 실행을 시작하지 못했을 때
     * (다른 서버의 살아 있는 실행 소유권 — task-lease). 호출부는 이미 'started' 로 응답했으므로 그대로 두면 실행·대기 항목
     * 없는 claim 행이 남는다(지난 소유권 점검은 running·paused 만 본다). 아직 claim 상태일 때만 failed 로 닫아 사용자가
     * 보고 다시 실행할 수 있게 한다 — 그 사이 다른 서버가 running 으로 올렸거나 취소됐으면 0행(false)이고 건드리지 않는다.
     */
    async failUnstartedClaim(taskId: string, error: string): Promise<boolean> {
        // 실패 전이는 이어받기 경계 — 이벤트와 한 문장(r6, 이벤트를 못 남기면 전이도 실패)
        const r = await this.query<{ prev: string }>(withTransitionEventSql(
            `UPDATE agent_tasks t SET status = 'failed', error = $2, failure_class = $3, completed_at = NOW(), updated_at = NOW(), terminal_notify_pending = TRUE
             FROM (SELECT id, status AS prev FROM agent_tasks WHERE id = $1 FOR UPDATE) o
             WHERE t.id = o.id AND o.prev IN ('queued', 'pending')
             RETURNING o.prev`, { taskId: '$1', to: "'failed'", reason: '$2' }),
            [taskId, error, classifyAgentTaskFailure(error)],
        );
        return (r.rowCount ?? 0) > 0 && !!r.rows[0];
    }

    /**
     * 진행 없이 되풀이된 복구 횟수 — 마지막 턴 체크포인트 기록(agent_task_checkpoints)과 마지막 초기화 이벤트(이전 중단·사용자의
     * 재실행/이어하기) 뒤에 남은 복구 claim 수. 실행한 적 없는 대기(queued) 행의 재제출은 세지 않는다. 이벤트 기록은 fail-open 이라
     * 실제보다 적게 셀 수 있다(그만큼 더 복구한다).
     */
    async countRecoveriesWithoutProgress(taskId: string): Promise<number> {
        const r = await this.query<{ n: number }>(
            `SELECT COUNT(*)::int AS n FROM agent_task_events e
             WHERE e.task_id = $1 AND e.reason = $2 AND e.from_status IS DISTINCT FROM 'queued'
               AND e.created_at > GREATEST(
                   COALESCE((SELECT MAX(c.created_at) FROM agent_task_checkpoints c WHERE c.task_id = $1), '-infinity'::timestamptz),
                   COALESCE((SELECT MAX(x.created_at) FROM agent_task_events x WHERE x.task_id = $1 AND x.reason = ANY($3::text[])), '-infinity'::timestamptz))`,
            [taskId, RECOVERY_CLAIM_REASON, [...RECOVERY_COUNT_RESET_REASONS]],
        );
        return Number(r.rows[0]?.n ?? 0);
    }

    /**
     * 복구 상한에 닿은 작업 닫기 — 복구가 읽은 상태(expectedPrev) 그대로인 중단 작업(running·paused 잔존, failed('server restarted'))만
     * failed(recovery_limit)로 바꾼다. 체크포인트는 그대로 둔다(사용자가 이어 할 수 있다). 그 사이 /execute·/resume·다른 서버의
     * 복구가 잡았으면 0행(false)이고 건드리지 않는다.
     */
    async failRecoveryLimit(taskId: string, expectedPrev: string, leaseOwner?: string): Promise<boolean> {
        // (2026-10-22 R2) 소유권 있는 pending 은 claim 중 죽은 행 — pending 을 읽었을 때만 소유권 컬럼을 본다(176 적용 전 폴백은 pending 을 넘기지 않는다)
        // (#1473) 지났거나 내 것일 때만 — 목록을 읽은 뒤 다른 서버가 claim 해 간 pending 은 닫지 않는다. owner 가 없으면 pending 을 맞추지 않는다.
        const leased = expectedPrev === 'pending' && leaseOwner !== undefined;
        const r = await this.query<{ prev: string }>(withTransitionEventSql(
            `UPDATE agent_tasks t SET status = 'failed', error = $2, failure_class = $3, completed_at = NOW(), updated_at = NOW(), terminal_notify_pending = TRUE
             FROM (SELECT id, status AS prev, error AS prev_error${leased ? ', lease_until, lease_owner' : ''} FROM agent_tasks WHERE id = $1 FOR UPDATE) o
             WHERE t.id = o.id AND o.prev = $4 AND (o.prev IN ('running', 'paused') OR (o.prev = 'failed' AND o.prev_error = $5)${leased ? ` OR ${reclaimableOrphanSql('o.prev', 'o.lease_until', 'o.lease_owner', '$6')}` : ''})
             RETURNING o.prev`, { taskId: '$1', to: "'failed'", reason: '$2' }), // 실패 전이 = 이어받기 경계, 이벤트와 한 문장(r6)
            [taskId, AGENT_TASK_RECOVERY_LIMIT_ERROR, classifyAgentTaskFailure(AGENT_TASK_RECOVERY_LIMIT_ERROR), expectedPrev, 'server restarted', ...(leased ? [leaseOwner] : [])],
        );
        return (r.rowCount ?? 0) > 0 && !!r.rows[0];
    }

    /**
     * 이 작업이 무엇이든 실행했는가(하네스 R1) — 도구 결과 스텝·실행 중 표식·실행 영수증 중 하나라도 있으면 true.
     * 체크포인트 없이 끊긴 작업을 처음부터 다시 실행해도 되는지 부팅 복구가 묻는다. 작업이 없으면 true(다시 실행하지 않는 쪽).
     */
    async hasExecutionTrace(taskId: string): Promise<boolean> {
        const r = await this.query<{ clean: boolean }>(
            `SELECT ${nothingExecutedSql('t.id', 't.in_flight_tool_call_id')} AS clean FROM agent_tasks t WHERE t.id = $1`,
            [taskId],
        );
        return r.rows[0]?.clean !== true;
    }

    private async recordEvent(taskId: string, from: string | null, to: string, reason: string): Promise<void> {
        await this.query(
            'INSERT INTO agent_task_events (task_id, from_status, to_status, reason) VALUES ($1, $2, $3, $4)',
            [taskId, from, to, reason],
        ).catch(() => { /* 이벤트 기록 실패는 작업을 막지 않는다 */ });
    }
}
