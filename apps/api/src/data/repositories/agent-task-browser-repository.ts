/**
 * 공유 샌드박스 브라우저의 제어권·세대와 브라우저 호출 기록 저장소(231).
 *
 * 실행 여부는 이 기록 하나로 판단한다. 상태 변경은 모두 조건부 UPDATE 한 문장이거나 한 트랜잭션이고,
 * 인계·실행 선점·결과 불명 종결은 세션 행 잠금으로 직렬화한다.
 *
 * @module data/repositories/agent-task-browser-repository
 */
import { BaseRepository } from './base-repository';
import { withTransaction, type TransactionClient } from '../retry-wrapper';
import { checkBrowserScreen, type BrowserNotRunReason, type BrowserRunningOutcome } from '../../utils/browser-call-rules';
import {
    STOPPED_BROWSER_INSTANCE,
    type BrowserCallRow, type BrowserFence, type BrowserSessionCheckRow, type BrowserSessionRow, type StartCallOptions,
} from './agent-task-browser-types';

export {
    STOPPED_BROWSER_INSTANCE,
    type BrowserCallRow, type BrowserFence, type BrowserSessionCheckRow, type BrowserSessionRow,
} from './agent-task-browser-types';

export class AgentTaskBrowserRepository extends BaseRepository {
    async getSession(taskId: string): Promise<BrowserSessionRow | undefined> {
        const result = await this.query<BrowserSessionRow>(
            'SELECT * FROM agent_task_browser_sessions WHERE task_id = $1', [taskId]);
        return result.rows[0];
    }

    async getCall(taskId: string, callId: string): Promise<BrowserCallRow | undefined> {
        const result = await this.query<BrowserCallRow>(
            'SELECT * FROM agent_task_browser_calls WHERE task_id = $1 AND call_id = $2', [taskId, callId]);
        return result.rows[0];
    }

    async planCalls(taskId: string, callIds: readonly string[]): Promise<BrowserCallRow[]> {
        const result = await this.query<BrowserCallRow>(
            `INSERT INTO agent_task_browser_calls (task_id, call_id, seen_epoch, state)
             SELECT $1, ids.call_id, COALESCE(s.observed_epoch, 0), 'planned'
             FROM unnest($2::text[]) AS ids(call_id)
             LEFT JOIN agent_task_browser_sessions s ON s.task_id = $1
             RETURNING *`, [taskId, [...callIds]]);
        return result.rows;
    }

    async openSession(
        taskId: string,
        opening: { reason: 'start' | 'takeover' } | ({ reason: 'restart' } & BrowserFence),
    ): Promise<BrowserSessionRow | undefined> {
        if (opening.reason === 'restart') {
            const result = await this.query<BrowserSessionRow>(
                `WITH active_task AS (
                    SELECT id FROM agent_tasks WHERE id = $1
                    AND status NOT IN ('completed', 'failed', 'cancelled') FOR NO KEY UPDATE
                 )
                 UPDATE agent_task_browser_sessions s
                 SET epoch = s.epoch + 1, epoch_reason = 'restart', restored = TRUE,
                     instance_id = NULL, updated_at = NOW()
                 FROM active_task
                 WHERE s.task_id = active_task.id AND s.control = 'agent'
                   AND s.epoch = $2 AND s.owner_generation = $3
                 RETURNING s.*`, [taskId, opening.epoch, opening.owner_generation]);
            return result.rows[0];
        }
        const result = await this.query<BrowserSessionRow>(
            `INSERT INTO agent_task_browser_sessions (task_id, control, epoch_reason, takeover_epoch)
             SELECT id, CASE WHEN $2::text = 'takeover' THEN 'handing_over' ELSE 'agent' END,
                    $2, CASE WHEN $2 = 'takeover' THEN 1 ELSE 0 END
             FROM agent_tasks WHERE id = $1 AND status NOT IN ('completed', 'failed', 'cancelled')
             FOR NO KEY UPDATE
             ON CONFLICT (task_id) DO NOTHING RETURNING *`, [taskId, opening.reason]);
        return result.rows[0];
    }

    async claimOwner(taskId: string, expectedOwner: string): Promise<BrowserSessionRow | undefined> {
        const result = await this.query<BrowserSessionRow>(
            `UPDATE agent_task_browser_sessions
             SET owner_generation = owner_generation + 1, updated_at = NOW()
             WHERE task_id = $1 AND owner_generation = $2 RETURNING *`, [taskId, expectedOwner]);
        return result.rows[0];
    }

    async recordInstance(
        taskId: string, fence: BrowserFence, instanceId: string,
    ): Promise<BrowserSessionRow | undefined> {
        const result = await this.query<BrowserSessionRow>(
            `UPDATE agent_task_browser_sessions
             SET instance_id = $4, updated_at = NOW()
             WHERE task_id = $1 AND epoch = $2 AND owner_generation = $3
               AND (instance_id IS NULL OR instance_id = $4)
             RETURNING *`, [taskId, fence.epoch, fence.owner_generation, instanceId]);
        return result.rows[0];
    }

    async beginTakeover(taskId: string, fence: BrowserFence): Promise<BrowserSessionRow | undefined> {
        const result = await this.query<BrowserSessionRow>(
            `UPDATE agent_task_browser_sessions
             SET control = 'handing_over', epoch = epoch + 1, epoch_reason = 'takeover',
                 takeover_epoch = epoch + 1, restored = FALSE, updated_at = NOW()
             WHERE task_id = $1 AND epoch = $2 AND owner_generation = $3 AND control = 'agent'
             RETURNING *`, [taskId, fence.epoch, fence.owner_generation]);
        return result.rows[0];
    }

    /**
     * 컨테이너가 사라진 세션을 새로 열며 바로 인계한다. restart 뒤 beginTakeover 로 나누면 restored 가 지워져
     * "새로 열림" 안내가 사라진다. 데몬이 죽은 user·handing_over 도 여기서 이어진다.
     * expectedInstance 는 컨테이너가 없다고 확인한 그 instance — 그 사이 다른 쪽이 띄웠으면 바꾸지 않는다.
     */
    async reopenTakeover(
        taskId: string, fence: BrowserFence, expectedInstance: string | null,
    ): Promise<BrowserSessionRow | undefined> {
        const result = await this.query<BrowserSessionRow>(
            `WITH active_task AS (
                SELECT id FROM agent_tasks WHERE id = $1
                AND status NOT IN ('completed', 'failed', 'cancelled') FOR NO KEY UPDATE
             )
             UPDATE agent_task_browser_sessions s
             SET control = 'handing_over', epoch = s.epoch + 1, epoch_reason = 'takeover',
                 takeover_epoch = s.epoch + 1, restored = TRUE, instance_id = NULL, updated_at = NOW()
             FROM active_task
             WHERE s.task_id = active_task.id AND s.epoch = $2 AND s.owner_generation = $3
               AND s.instance_id IS NOT DISTINCT FROM $4
             RETURNING s.*`, [taskId, fence.epoch, fence.owner_generation, expectedInstance]);
        return result.rows[0];
    }

    /**
     * 데몬이 죽은 user·handing_over 를 아무도 다시 열지 않을 때 점검이 agent 로 되돌린다. 실행 중이던 호출은
     * 결과를 받을 길이 없으므로 같은 트랜잭션에서 종결한다(읽기 전용으로 확인된 것만 failed, 나머지는 unknown+unresolved).
     * user 였으면 실제로 반환된 것이므로 released_epoch 를 남긴다.
     */
    async returnLostControl(
        taskId: string, fence: BrowserFence, expectedInstance: string | null, readOnlyCallIds: readonly string[],
    ): Promise<BrowserSessionRow | undefined> {
        return withTransaction(this.pool, async (client) => {
            const result = await client.query(
                `UPDATE agent_task_browser_sessions
                 SET control = 'agent', instance_id = NULL, updated_at = NOW(),
                     released_epoch = CASE WHEN control = 'user' THEN epoch ELSE released_epoch END
                 WHERE task_id = $1 AND epoch = $2 AND owner_generation = $3
                   AND control IN ('user', 'handing_over') AND instance_id IS NOT DISTINCT FROM $4
                 RETURNING *`, [taskId, fence.epoch, fence.owner_generation, expectedInstance]);
            const session = result.rows[0] as BrowserSessionRow | undefined;
            if (!session) return undefined;
            await this.settleRunningCalls(client, taskId, readOnlyCallIds);
            return session;
        });
    }

    async completeTakeover(taskId: string, fence: BrowserFence): Promise<BrowserSessionRow | undefined> {
        const result = await this.query<BrowserSessionRow>(
            `UPDATE agent_task_browser_sessions
             SET control = 'user', last_user_at = NOW(), updated_at = NOW()
             WHERE task_id = $1 AND epoch = $2 AND owner_generation = $3 AND control = 'handing_over'
             RETURNING *`, [taskId, fence.epoch, fence.owner_generation]);
        return result.rows[0];
    }

    /**
     * opts.idleMs — 무활동 반환(점검): 그 사이 사용자가 다시 조작했으면 돌려주지 않는다('conflict').
     * opts.refuseEnded — 사용자 요청: 끝난 작업에서는 이미 돌려준 세대의 재시도만 받고 새 반환은 'task_ended'
     * (종료 기록과 브라우저 정리 사이에 온 반환이 제어권을 바꾸지 않게 — 부팅 복구가 되살릴 실패는 끝난 것이 아니다).
     */
    async release(
        taskId: string, fence: BrowserFence, opts: { idleMs?: number; refuseEnded?: { restartError: string } } = {},
    ): Promise<'released' | 'cancelled' | 'already_released' | 'conflict' | 'task_ended'> {
        return withTransaction(this.pool, async (client) => {
            const session = await this.lockSession(client, taskId);
            if (!session || session.owner_generation !== fence.owner_generation) return 'conflict';
            if (session.released_epoch > 0 && session.released_epoch === fence.epoch) return 'already_released';
            if (opts.refuseEnded && (await client.query(
                `SELECT 1 FROM agent_tasks WHERE id = $1
                   AND (status IN ('completed', 'cancelled') OR (status = 'failed' AND error IS DISTINCT FROM $2))`,
                [taskId, opts.refuseEnded.restartError])).rowCount) return 'task_ended';
            if (session.epoch !== fence.epoch || session.control === 'agent') return 'conflict';
            const result = await client.query(
                `UPDATE agent_task_browser_sessions
                 SET control = 'agent', updated_at = NOW(),
                     released_epoch = CASE WHEN control = 'user' THEN epoch ELSE released_epoch END
                 WHERE task_id = $1 AND epoch = $2 AND owner_generation = $3 AND control = $4
                   AND ($5::double precision IS NULL
                        OR CASE WHEN control = 'user' THEN COALESCE(last_user_at, updated_at) ELSE updated_at END
                           <= NOW() - make_interval(secs => $5))`,
                [taskId, fence.epoch, fence.owner_generation, session.control, opts.idleMs === undefined ? null : opts.idleMs / 1000]);
            if (!result.rowCount) return 'conflict';
            return session.control === 'user' ? 'released' : 'cancelled';
        });
    }

    async forceTakeover(
        taskId: string, fence: BrowserFence, instanceId: string, readOnlyCallIds: readonly string[],
    ): Promise<BrowserSessionRow | undefined> {
        return withTransaction(this.pool, (client) => this.applyForce(client, taskId, fence, instanceId, readOnlyCallIds));
    }

    /**
     * 강제 인계 — 세션 행을 먼저 잡고(그 세대의 handing_over 일 때만) 잡은 동안에만 페이지를 버린다(reset). 인계 취소·정상 완료·반환이
     * 먼저 확정됐으면 reset 을 보내지 않는다('conflict'). reset 결과를 모르면(실패·응답 없음) 페이지가 사라졌을 수 있으므로
     * instance 를 'stopped' 로 두어 다음 사용이 새로 연 것(restored)으로 알게 하고 'reset_failed'.
     */
    async forceTakeoverWithReset(
        taskId: string, fence: BrowserFence, readOnlyCallIds: readonly string[], reset: () => Promise<string | null>,
    ): Promise<BrowserSessionRow | 'conflict' | 'reset_failed'> {
        return withTransaction(this.pool, async (client) => {
            const session = await this.lockSession(client, taskId);
            if (session?.control !== 'handing_over' || session.epoch !== fence.epoch
                || session.owner_generation !== fence.owner_generation) return 'conflict';
            const instanceId = await reset();
            if (!instanceId) {
                await client.query('UPDATE agent_task_browser_sessions SET instance_id = $2, updated_at = NOW() WHERE task_id = $1',
                    [taskId, STOPPED_BROWSER_INSTANCE]);
                return 'reset_failed';
            }
            return await this.applyForce(client, taskId, fence, instanceId, readOnlyCallIds) ?? 'conflict';
        });
    }

    private async applyForce(
        client: TransactionClient, taskId: string, fence: BrowserFence, instanceId: string, readOnlyCallIds: readonly string[],
    ): Promise<BrowserSessionRow | undefined> {
        const result = await client.query(
            `UPDATE agent_task_browser_sessions
             SET control = 'user', restored = TRUE, instance_id = $4, last_url = NULL,
                 last_user_at = NOW(), updated_at = NOW()
             WHERE task_id = $1 AND epoch = $2 AND owner_generation = $3 AND control = 'handing_over'
             RETURNING *`, [taskId, fence.epoch, fence.owner_generation, instanceId]);
        const session = result.rows[0] as BrowserSessionRow | undefined;
        if (session) await this.settleRunningCalls(client, taskId, readOnlyCallIds);
        return session;
    }

    async markNotRun(taskId: string, callId: string, reason: BrowserNotRunReason): Promise<boolean> {
        const result = await this.query(
            `UPDATE agent_task_browser_calls SET state = 'not_run', reason = $3, updated_at = NOW()
             WHERE task_id = $1 AND call_id = $2 AND state = 'planned'`, [taskId, callId, reason]);
        return !!result.rowCount;
    }

    /** prior_running — 결과를 확인하지 못한 다른 호출이 있어 쓰기를 선점하지 않았다(대조로 닫히기 전에는 다른 id 의 쓰기 금지) */
    async startCall(options: StartCallOptions): Promise<'started' | 'conflict' | 'approval_required' | 'prior_running'> {
        return withTransaction(this.pool, async (client) => {
            const { taskId, callId, epoch, owner_generation, instanceId, specHash, approval } = options;
            // 인계와 결과 불명 종결도 이 행에서 직렬화한다.
            const session = await this.lockSession(client, taskId);
            if (!session || session.control !== 'agent' || session.epoch !== epoch
                || session.owner_generation !== owner_generation || session.instance_id !== instanceId) {
                return 'conflict';
            }
            const call = await client.query(
                `SELECT seen_epoch FROM agent_task_browser_calls
                 WHERE task_id = $1 AND call_id = $2 AND state = 'planned' FOR NO KEY UPDATE`, [taskId, callId]);
            const planned = call.rows[0] as { seen_epoch: number } | undefined;
            if (!planned || checkBrowserScreen(session, planned.seen_epoch, options.firstAction).kind === 'not_run') {
                return 'conflict';
            }
            if (options.hasWrite && (await client.query(`SELECT 1 FROM agent_task_browser_calls WHERE task_id = $1
                 AND state = 'running' AND call_id <> $2 AND has_write IS DISTINCT FROM FALSE LIMIT 1`, [taskId, callId])).rowCount) {
                return 'prior_running';
            }
            const unresolved = options.hasWrite ? await this.unresolvedIds(client, taskId) : [];
            if (unresolved.length) {
                const approvedIds = new Set(approval?.unresolvedIds);
                if (!approval || approvedIds.size !== unresolved.length || !unresolved.every((id) => approvedIds.has(id))) {
                    return 'approval_required';
                }
            }
            if (unresolved.length) await client.query('SAVEPOINT browser_call_start');
            const started = await client.query(
                `UPDATE agent_task_browser_calls
                 SET state = 'running', spec_hash = $3, epoch = $4, instance_id = $5, has_write = $6, updated_at = NOW()
                 WHERE task_id = $1 AND call_id = $2 AND state = 'planned'`,
                [taskId, callId, specHash, epoch, instanceId, options.hasWrite]);
            if (!started.rowCount) return 'conflict';
            if (unresolved.length && approval) {
                if (!await approval.consume(client)) {
                    await client.query('ROLLBACK TO SAVEPOINT browser_call_start');
                    return 'approval_required';
                }
                await client.query(
                    `UPDATE agent_task_browser_calls SET unresolved = FALSE, updated_at = NOW()
                     WHERE task_id = $1 AND call_id = ANY($2::text[]) AND unresolved`, [taskId, unresolved]);
            }
            await client.query(
                'UPDATE agent_task_browser_sessions SET last_agent_at = NOW(), updated_at = NOW() WHERE task_id = $1',
                [taskId]);
            return 'started';
        });
    }

    async finishCall(
        taskId: string, callId: string, ownerGeneration: string,
        execution: { epoch: number; instanceId: string; specHash: string }, outcome: BrowserRunningOutcome,
    ): Promise<boolean> {
        return withTransaction(this.pool, async (client) => {
            const session = await this.lockSession(client, taskId);
            if (!session || session.owner_generation !== ownerGeneration) return false;
            // 정상 인계 이후에도 앞 세대의 결과는 종결할 수 있다.
            const result = await client.query(
                `UPDATE agent_task_browser_calls SET state = $6, unresolved = $7, reason = $8, updated_at = NOW()
                 WHERE task_id = $1 AND call_id = $2 AND state = 'running'
                   AND epoch = $3 AND instance_id = $4 AND spec_hash = $5`,
                [taskId, callId, execution.epoch, execution.instanceId, execution.specHash,
                    outcome.state, outcome.unresolved, 'reason' in outcome ? outcome.reason : null]);
            return !!result.rowCount;
        });
    }

    async recordObservation(taskId: string, fence: BrowserFence): Promise<boolean> {
        const result = await this.query(
            `UPDATE agent_task_browser_sessions SET observed_epoch = $2, updated_at = NOW()
             WHERE task_id = $1 AND epoch >= $2 AND owner_generation = $3 AND observed_epoch < $2`, [taskId, fence.epoch, fence.owner_generation]);
        return !!result.rowCount;
    }

    /** 대조 대상 — 결과를 아직 확인하지 못한 호출 */
    async listRunningCalls(taskId: string): Promise<BrowserCallRow[]> {
        const result = await this.query<BrowserCallRow>(
            `SELECT * FROM agent_task_browser_calls WHERE task_id = $1 AND state = 'running' ORDER BY created_at`, [taskId]);
        return result.rows;
    }

    /** 다시 열 때 갈 주소 — 주소 검사를 통과한 에이전트 결과의 마지막 주소만 쓴다 */
    async recordLastUrl(taskId: string, ownerGeneration: string, url: string): Promise<boolean> {
        const result = await this.query(
            `UPDATE agent_task_browser_sessions SET last_url = $3, updated_at = NOW()
             WHERE task_id = $1 AND owner_generation = $2`, [taskId, ownerGeneration, url]);
        return !!result.rowCount;
    }

    async listUnresolved(taskId: string): Promise<string[]> {
        const result = await this.query<{ call_id: string }>(
            `SELECT call_id FROM agent_task_browser_calls
             WHERE task_id = $1 AND unresolved ORDER BY call_id`, [taskId]);
        return result.rows.map((row) => row.call_id);
    }

    async inheritContinuation(parentId: string, childId: string): Promise<boolean> {
        return withTransaction(this.pool, async (client) => {
            // 첫 세션 생성과 순서를 맞추고 부모·자식은 항상 같은 순서로 잠근다.
            const tasks = await client.query(
                'SELECT id FROM agent_tasks WHERE id = ANY($1::text[]) ORDER BY id FOR NO KEY UPDATE', [[parentId, childId]]);
            if (tasks.rowCount !== 2) return false;
            const sessions = await client.query(
                `SELECT * FROM agent_task_browser_sessions WHERE task_id = ANY($1::text[])
                 ORDER BY task_id FOR NO KEY UPDATE`, [[parentId, childId]]);
            const rows = sessions.rows as BrowserSessionRow[];
            const parent = rows.find((row) => row.task_id === parentId);
            const child = rows.find((row) => row.task_id === childId);
            if (parent && parent.control !== 'agent') return false;
            if (child && (child.control !== 'agent' || child.epoch_reason !== 'start'
                || child.epoch !== 1 || child.instance_id !== null || child.observed_epoch !== 0)) return false;
            const pending = await client.query(
                `SELECT 1 FROM agent_task_browser_calls WHERE task_id = $1 AND state = 'running' LIMIT 1`, [parentId]);
            if (pending.rowCount) return false;
            if (parent && parent.observed_epoch < parent.takeover_epoch) {
                await client.query(
                    `INSERT INTO agent_task_browser_sessions (task_id, control, epoch_reason, takeover_epoch)
                     VALUES ($1, 'agent', 'start', 1)
                     ON CONFLICT (task_id) DO UPDATE SET takeover_epoch = 1, updated_at = NOW()`, [childId]);
            }
            await client.query(
                `UPDATE agent_task_browser_calls SET task_id = $2, updated_at = NOW()
                 WHERE task_id = $1 AND unresolved`, [parentId, childId]);
            return true;
        });
    }

    /** 넘겨받은 사용자의 조작 — 세대와 제어권이 맞을 때만 마지막 조작 시각을 남기고 그 행을 준다(무활동 반환의 기준) */
    /**
     * 넘겨받은 사용자 입력 — 사용자 제어인 그 세대의 행을 잠그고(마지막 조작 시각 갱신) 잠근 채 send(데몬 전송)의 응답을 기다린다.
     * 반환·강제 인계·새 인계는 같은 행을 잠그므로 이 입력이 데몬에서 끝난 뒤에야 확정된다 — 반환 뒤에 늦게 닿는 입력이 없다.
     * 데몬에 이미 닿은 뒤 COMMIT 만 실패하면(시각 저장 실패) 데몬의 답을 그대로 돌려준다
     */
    async withUserInput<T>(taskId: string, epoch: number, send: (row: BrowserSessionRow) => Promise<T>): Promise<T | 'conflict'> {
        let sent: { value: T } | undefined;
        try {
            return await withTransaction(this.pool, async (client) => {
                const result = await client.query(
                    `UPDATE agent_task_browser_sessions SET last_user_at = NOW()
                     WHERE task_id = $1 AND epoch = $2 AND control = 'user' RETURNING *`, [taskId, epoch]);
                const row = result.rows[0] as BrowserSessionRow | undefined;
                if (!row) return 'conflict' as const;
                sent = { value: await send(row) };
                return sent.value;
            });
        } catch (e) {
            if (sent) return sent.value;
            throw e;
        }
    }

    /** 점검 대상 — 사용자 쪽 제어이거나 브라우저를 띄워 둔 세션 */
    async listSessionsToCheck(): Promise<BrowserSessionCheckRow[]> {
        const result = await this.query<BrowserSessionCheckRow>(
            `SELECT s.*,
                    (EXTRACT(EPOCH FROM NOW() - CASE WHEN s.control = 'agent' THEN GREATEST(s.updated_at, s.last_agent_at, s.last_user_at)
                        ELSE s.updated_at END) * 1000)::double precision AS idle_ms,
                    (EXTRACT(EPOCH FROM NOW() - CASE WHEN s.control = 'user' THEN COALESCE(s.last_user_at, s.updated_at)
                        ELSE s.updated_at END) * 1000)::double precision AS user_idle_ms,
                    EXISTS (SELECT 1 FROM agent_task_approvals a WHERE a.task_id = s.task_id AND a.status = 'pending'
                        AND a.expires_at > NOW() AND a.tool_name = 'ask_human' AND a.args->>'handoff' = 'browser') AS handoff_pending
             FROM agent_task_browser_sessions s
             WHERE s.control IN ('user', 'handing_over') OR (s.instance_id IS NOT NULL AND s.instance_id <> $1)
             ORDER BY s.updated_at`, [STOPPED_BROWSER_INSTANCE]);
        return result.rows;
    }

    /**
     * 쉬는 에이전트 브라우저를 내리기 직전에 세션에서 떼어 낸다 — 그 뒤의 호출 선점은 instance 가 달라 실패하고 새로 연다.
     * 실행 중인 호출이 있거나 그 사이 다시 쓰기 시작했으면 바꾸지 않는다.
     */
    async retireIdleInstance(taskId: string, fence: BrowserFence, instanceId: string, idleMs: number): Promise<boolean> {
        const result = await this.query(
            `UPDATE agent_task_browser_sessions s SET instance_id = $5, updated_at = NOW()
             WHERE s.task_id = $1 AND s.epoch = $2 AND s.owner_generation = $3 AND s.control = 'agent' AND s.instance_id = $4
               AND GREATEST(s.updated_at, s.last_agent_at, s.last_user_at) <= NOW() - make_interval(secs => $6)
               AND NOT EXISTS (SELECT 1 FROM agent_task_browser_calls c WHERE c.task_id = s.task_id AND c.state = 'running')`,
            [taskId, fence.epoch, fence.owner_generation, instanceId, STOPPED_BROWSER_INSTANCE, idleMs / 1000]);
        return !!result.rowCount;
    }

    /** 작업이 끝나 브라우저를 내린다 — 다시 실행하면 새로 연 것으로 알린다 */
    async markStopped(taskId: string): Promise<void> {
        await this.query(
            `UPDATE agent_task_browser_sessions SET instance_id = $2, updated_at = NOW()
             WHERE task_id = $1 AND control = 'agent' AND instance_id IS NOT NULL AND instance_id <> $2`,
            [taskId, STOPPED_BROWSER_INSTANCE]);
    }

    /** 브라우저를 내린 작업의 끝나지 않은 호출을 결과 불명으로 닫는다 — 결과를 받을 길이 없다(이어가기 승계 전) */
    async settleLostCalls(taskId: string): Promise<void> {
        await withTransaction(this.pool, async (client) => {
            await this.lockSession(client, taskId);
            await this.settleRunningCalls(client, taskId, []);
        });
    }

    /** 이미 브라우저를 쓰기 시작한 후속 작업에는 미해결 쓰기만 옮긴다(세션은 그대로) */
    async moveUnresolvedCalls(parentId: string, childId: string): Promise<void> {
        await this.query(
            'UPDATE agent_task_browser_calls SET task_id = $2, updated_at = NOW() WHERE task_id = $1 AND unresolved', [parentId, childId]);
    }

    /** 컨테이너 정리용 작업 상태 — 지워진 작업은 나오지 않는다 */
    async getTaskStates(taskIds: readonly string[]): Promise<Map<string, { status: string; error: string | null }>> {
        const result = await this.query<{ id: string; status: string; error: string | null }>(
            'SELECT id, status, error FROM agent_tasks WHERE id = ANY($1::text[])', [[...taskIds]]);
        return new Map(result.rows.map((row) => [row.id, { status: row.status, error: row.error }]));
    }

    private async lockSession(client: TransactionClient, taskId: string): Promise<BrowserSessionRow | undefined> {
        const result = await client.query(
            'SELECT * FROM agent_task_browser_sessions WHERE task_id = $1 FOR NO KEY UPDATE', [taskId]);
        return result.rows[0] as BrowserSessionRow | undefined;
    }

    /**
     * 결과를 더는 받을 수 없는 실행 중 호출의 종결. 읽기 전용임을 확인한 호출(실행 중인 서버가 아는 것, 선점 때 기록한 것)만
     * 결과 불명에서 제외한다 — 기록이 없는 옛 호출은 쓰기로 본다.
     */
    private async settleRunningCalls(
        client: TransactionClient, taskId: string, readOnlyCallIds: readonly string[],
    ): Promise<void> {
        await client.query(
            `UPDATE agent_task_browser_calls
             SET state = CASE WHEN call_id = ANY($2::text[]) OR has_write = FALSE THEN 'failed' ELSE 'unknown' END,
                 unresolved = NOT (call_id = ANY($2::text[]) OR has_write IS NOT DISTINCT FROM FALSE), updated_at = NOW()
             WHERE task_id = $1 AND state = 'running'`, [taskId, [...readOnlyCallIds]]);
    }

    private async unresolvedIds(client: TransactionClient, taskId: string): Promise<string[]> {
        const result = await client.query(
            'SELECT call_id FROM agent_task_browser_calls WHERE task_id = $1 AND unresolved', [taskId]);
        return (result.rows as Array<{ call_id: string }>).map((row) => row.call_id);
    }
}
