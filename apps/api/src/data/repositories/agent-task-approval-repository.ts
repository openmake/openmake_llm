/**
 * Agent Task 승인 대기 영속 저장소 (Durable Task Runtime 1단계, 124).
 *
 * ApprovalRegistry(메모리 waiter)의 뒤에 붙는 저장소. 요청 시 pending 행을 만들고 결정·만료를
 * 기록한다. 프로세스가 내려간 동안 승인함(/approvals)이 pending 을 계속 보여 주고, 사용자가 그때
 * 내린 결정은 재개된 작업이 같은 호출을 다시 요청할 때 소비한다(consumed_at).
 *
 * 전부 fail-open 계약: 여기서 나는 오류가 승인 흐름(메모리 waiter)을 막지 않는다 — 호출부가 catch.
 *
 * @module data/repositories/agent-task-approval-repository
 */
import { BaseRepository } from './base-repository';
import { withRetry, withTransaction, type TransactionClient } from '../retry-wrapper';
import { createdAfterTakeoverBoundarySql, decidedAfterTakeoverBoundarySql } from './agent-task-event-sql';
import { hashToolArgs } from '../../utils/args-hash';

export type ApprovalRowStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'aborted' | 'revoked';
export type ApprovalEventKind = 'requested' | 'approved' | 'rejected' | 'answered' | 'revoked' | 'reassigned' | 'escalated' | 'expired' | 'aborted';

export interface ApprovalRow {
    approval_id: string;
    task_id: string;
    user_id: string;
    tool_name: string;
    args: Record<string, unknown> | null;
    args_hash: string;
    /** 위험 등급(config/tool-policy, 125) — 요청 시점 분류. 구 행은 NULL(조회 시 재분류). */
    risk_class: string | null;
    status: ApprovalRowStatus;
    answer_text: string | null;
    created_at: string;
    expires_at: string;
    decided_at: string | null;
    consumed_at: string | null;
    /** 138 */
    preview?: string | null;
    decided_by?: string | null;
    revoked_at?: string | null;
    assignee_user_id?: string | null;
    escalated_at?: string | null;
    escalation_reason?: string | null;
    /** 259 — 승인을 물을 때 정한 대상 서버. 정하지 못했으면 server_id 는 NULL, server_name 은 호출이 댄 이름 */
    server_id?: string | null;
    server_name?: string | null;
}

/** 사용자에게 브라우저 조작을 부탁한 질문(ask_human + handoff:'browser')인가 — SQL 과 코드가 같은 기준을 쓴다 */
export const BROWSER_HANDOFF_SQL = "(tool_name = 'ask_human' AND args->>'handoff' = 'browser')";
export function isBrowserHandoffQuestion(toolName: string, args: Record<string, unknown> | null | undefined): boolean {
    return toolName === 'ask_human' && args?.handoff === 'browser';
}

/** PURE: 같은 도구 호출을 재시작 후 다시 알아보기 위한 키 — 키를 정렬한 인자 JSON 의 sha256(utils/args-hash). */
export function hashApprovalArgs(args: Record<string, unknown>): string {
    return hashToolArgs(args);
}

/** 커밋을 보냈는데 응답을 받지 못했다 — 저장됐는지 모른다. 부르는 쪽은 실행하지 않는 쪽으로 끝낸다. */
export class ApprovalOutcomeUnknownError extends Error {
    constructor(cause: unknown) {
        super(`승인 저장의 결과를 모름: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
        this.name = 'ApprovalOutcomeUnknownError';
    }
}

export class AgentTaskApprovalRepository extends BaseRepository {
    /**
     * 승인 요청을 넣는다. 한 호출(task+tool+args)의 살아 있는 행(대기 중이거나 미소비 결정)은 서버 하나의 것만 있다 — 다른 서버로 물었던 것을
     * 같은 트랜잭션에서 닫고 그 id 를 돌려준다. 넣지 못하면 닫은 것도 되돌려진다. 호출 단위 잠금이라 두 서버로 동시에 물어도 함께 남지 않는다.
     * 자동으로 다시 돌리지 않는다(연결을 얻는 것만 다시 한다) — 커밋된 뒤 응답만 끊긴 것을 다시 돌리면 그 사이 다른 서버로 물은 행을 닫는다.
     * 커밋을 보낸 뒤의 오류는 ApprovalOutcomeUnknownError 다.
     * 서버가 없는 요청(질문·내장 도구)은 닫을 것이 없어 한 문장으로 넣고, 다른 질의처럼 다시 시도한다.
     */
    async insertPending(row: {
        approvalId: string; taskId: string; userId: string; toolName: string;
        args: Record<string, unknown>; argsHash: string; timeoutMs: number; riskClass?: string; preview?: string;
        serverId?: string | null; serverName?: string | null;
    }): Promise<string[] | void> {
        const insert = `INSERT INTO agent_task_approvals (approval_id, task_id, user_id, tool_name, args, args_hash, expires_at, risk_class, preview, server_id, server_name)
             VALUES ($1, $2, $3, $4, $5, $6, NOW() + make_interval(secs => $7), $8, $9, $10, $11)
             ON CONFLICT (approval_id) DO NOTHING`;
        const values = [row.approvalId, row.taskId, row.userId, row.toolName, JSON.stringify(row.args ?? {}), row.argsHash, row.timeoutMs / 1000, row.riskClass ?? null, row.preview ?? null,
            row.serverId ?? null, row.serverName ?? null];
        if (!row.serverId && !row.serverName) { await this.query(insert, values); return []; }
        let sent = false;
        try {
            return await withTransaction({ connect: () => withRetry(() => this.pool.connect(), { operation: 'approval connect' }) }, async (tx) => {
                const call = [row.taskId, row.toolName, row.argsHash];
                await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`approval-call:${call.join(':')}`]);
                const closed = await this.closeForOtherServers(tx, call, row.serverId ?? null);
                await tx.query(insert, values);
                sent = true;
                return closed;
            });
        } catch (e) {
            throw sent ? new ApprovalOutcomeUnknownError(e) : e;
        }
    }

    /**
     * 같은 호출을 다른 서버로 물었던 살아 있는 행을 닫는다 — 대기·승인은 aborted, 거절은 상태를 둔 채 소비 표시(voidUnconsumedForTask 와 같은 규칙).
     * 행은 지우지 않고, 닫은 까닭(server_changed)과 새 대상 서버를 승인 이벤트에 남긴다.
     */
    private async closeForOtherServers(tx: TransactionClient, call: string[], serverId: string | null): Promise<string[]> {
        const r = await tx.query(
            `WITH closed AS (
                 UPDATE agent_task_approvals
                    SET status = CASE WHEN status = 'rejected' THEN status ELSE 'aborted' END,
                        consumed_at = CASE WHEN status = 'rejected' THEN NOW() ELSE consumed_at END,
                        decided_at = COALESCE(decided_at, NOW())
                  WHERE task_id = $1 AND tool_name = $2 AND args_hash = $3 AND server_id IS DISTINCT FROM $4::text
                    AND status IN ('pending', 'approved', 'rejected') AND consumed_at IS NULL
                 RETURNING approval_id),
             logged AS (
                 INSERT INTO agent_task_approval_events (approval_id, kind, detail)
                 SELECT approval_id, 'aborted', jsonb_build_object('reason', 'server_changed', 'serverId', $4::text) FROM closed)
             SELECT approval_id FROM closed`,
            [...call, serverId],
        );
        return (r.rows as Array<{ approval_id: string }>).map((c) => c.approval_id);
    }

    /** 결정 기록 — pending 행에만 적용(이미 결정된 행은 그대로). 성공 시 true. decidedBy 는 138. */
    async markDecided(approvalId: string, status: Exclude<ApprovalRowStatus, 'pending'>, answerText?: string, decidedBy?: string | null, consumed = false): Promise<boolean> {
        // consumed=true: 살아 있는 waiter 가 결정 즉시 실행한 경우 — 재시작 이어받기·철회 대상에서 제외(138)
        const r = await this.query(
            `UPDATE agent_task_approvals SET status = $2, answer_text = $3, decided_at = NOW(), decided_by = COALESCE($4, decided_by),
                    consumed_at = CASE WHEN $5 THEN NOW() ELSE consumed_at END
             WHERE approval_id = $1 AND status = 'pending'`,
            [approvalId, status, answerText ?? null, decidedBy ?? null, consumed],
        );
        return (r.rowCount ?? 0) > 0;
    }

    /**
     * 철회(138) — approved 이면서 아직 소비되지 않은 결정만 되돌린다(프로세스가 내려간 사이 내린 승인).
     * 살아 있는 waiter 는 결정 즉시 실행돼 되돌릴 수 없다 → 'consumed'.
     * 소유자·담당자·관리자(asAdmin)가 아니면 행이 없는 것과 같다('not_found') — 라우트의 검사와 겹치는 두 번째 문이다(보안 점검 A1-4).
     */
    async revokeUnconsumed(approvalId: string, actorId: string, asAdmin = false): Promise<'revoked' | 'consumed' | 'not_found'> {
        const mine = 'approval_id = $1 AND ($3::boolean OR user_id = $2 OR assignee_user_id = $2)';
        const r = await this.query(
            `UPDATE agent_task_approvals SET status = 'revoked', revoked_at = NOW(), decided_by = $2
             WHERE ${mine} AND status = 'approved' AND consumed_at IS NULL`,
            [approvalId, actorId, asAdmin],
        );
        if ((r.rowCount ?? 0) > 0) return 'revoked';
        const exists = await this.query(`SELECT 1 FROM agent_task_approvals WHERE ${mine}`, [approvalId, actorId, asAdmin]);
        return exists.rows[0] ? 'consumed' : 'not_found';
    }

    /** 상태와 상관없이 승인 행 하나 — 철회처럼 이미 결정된 승인의 주체를 확인할 때 쓴다. */
    async getById(approvalId: string): Promise<ApprovalRow | undefined> {
        const r = await this.query<ApprovalRow>('SELECT * FROM agent_task_approvals WHERE approval_id = $1', [approvalId]);
        return r.rows[0];
    }

    /** 최근 결정(승인함 "최근 결정" 섹션) — approved/revoked, 소유자 기준. revocable = approved 이고 미소비. */
    async listRecentDecisions(userId: string, sinceMs: number, limit = 50): Promise<Array<ApprovalRow & { revocable: boolean }>> {
        const r = await this.query<ApprovalRow & { revocable: boolean }>(
            `SELECT *, (status = 'approved' AND consumed_at IS NULL) AS revocable FROM agent_task_approvals
             WHERE user_id = $1 AND status IN ('approved', 'revoked') AND decided_at >= NOW() - make_interval(secs => $2)
             ORDER BY decided_at DESC LIMIT $3`,
            [userId, sinceMs / 1000, limit],
        );
        return r.rows;
    }

    /** 승인 이벤트(138) — 실패는 호출부가 삼킨다. */
    async recordEvent(approvalId: string, kind: ApprovalEventKind, actorId: string | null, detail?: Record<string, unknown>): Promise<void> {
        await this.query(
            'INSERT INTO agent_task_approval_events (approval_id, actor_id, kind, detail) VALUES ($1, $2, $3, $4::jsonb)',
            [approvalId, actorId, kind, JSON.stringify(detail ?? {})],
        );
    }

    /** 사용자가 봐야 하는 살아 있는 pending 행(만료 전) — 담당자(assignee) 가 있으면 그 사람, 없으면 소유자(138). */
    async listPending(userId: string): Promise<ApprovalRow[]> {
        const r = await this.query<ApprovalRow>(
            `SELECT * FROM agent_task_approvals
             WHERE COALESCE(assignee_user_id, user_id) = $1 AND status = 'pending' AND expires_at > NOW()
             ORDER BY created_at ASC`,
            [userId],
        );
        return r.rows;
    }

    /** 담당자 변경(138) — pending 행만. escalate 면 escalated_at·사유를 함께 남긴다. */
    async reassign(approvalId: string, toUserId: string, opts: { escalate?: boolean; reason?: string | null } = {}): Promise<boolean> {
        const r = await this.query(
            `UPDATE agent_task_approvals SET assignee_user_id = $2,
                    escalated_at = CASE WHEN $3 THEN NOW() ELSE escalated_at END,
                    escalation_reason = CASE WHEN $3 THEN $4 ELSE escalation_reason END
             WHERE approval_id = $1 AND status = 'pending'`,
            [approvalId, toUserId, !!opts.escalate, opts.reason ?? null],
        );
        return (r.rowCount ?? 0) > 0;
    }

    async getPending(approvalId: string): Promise<ApprovalRow | undefined> {
        const r = await this.query<ApprovalRow>(
            `SELECT * FROM agent_task_approvals WHERE approval_id = $1 AND status = 'pending' AND expires_at > NOW()`,
            [approvalId],
        );
        return r.rows[0];
    }

    /**
     * 재시작 후 이어받기 — 같은 호출(task+tool+args)을 같은 서버로 물은 가장 최근 행 중 ① 미소비 결정(approved/
     * rejected) 또는 ② 아직 살아 있는 pending 을 돌려준다. 결정 행은 소비 표시해 1회만 쓴다.
     * 작업의 마지막 취소·실패 전이(agent_task_events)보다 앞서 내린 결정은 쓰지 않는다 — 그 실행이 끝나며 closeTask 가 무효화했어야 할
     * 결정이라, 무효화가 실패하고 재시작돼도 재실행이 재승인 없이 쓰지 않게 한다(fail-closed, 영속 기준). 서버 재시작으로 끊긴 실패
     * ('server restarted' — 좀비 정리·종료 중단 기록)는 경계가 아니다: 그 결정은 재개가 이어받는다(124).
     * 브라우저 조작을 부탁한 질문의 답은 여기서 소비하지 않는다 — 결과 스텝을 저장한 뒤 markConsumed 로 표시한다(그 전에 끊기면 다시 쓴다).
     */
    async takeoverForCall(taskId: string, toolName: string, argsHash: string, serverId: string | null = null): Promise<ApprovalRow | undefined> {
        const decided = await this.query<ApprovalRow>(
            `UPDATE agent_task_approvals SET consumed_at = CASE WHEN ${BROWSER_HANDOFF_SQL} THEN NULL ELSE NOW() END
             WHERE approval_id = (
                 SELECT approval_id FROM agent_task_approvals
                 WHERE task_id = $1 AND tool_name = $2 AND args_hash = $3 AND server_id IS NOT DISTINCT FROM $4::text
                   AND status IN ('approved', 'rejected') AND consumed_at IS NULL
                   AND ${decidedAfterTakeoverBoundarySql('agent_task_approvals', '$1')}
                 ORDER BY decided_at DESC LIMIT 1)
             RETURNING *`,
            [taskId, toolName, argsHash, serverId],
        );
        if (decided.rows[0]) return decided.rows[0];
        const pending = await this.query<ApprovalRow>(
            `SELECT * FROM agent_task_approvals
             WHERE task_id = $1 AND tool_name = $2 AND args_hash = $3 AND server_id IS NOT DISTINCT FROM $4::text
               AND status = 'pending' AND expires_at > NOW()
             ORDER BY created_at DESC LIMIT 1`,
            [taskId, toolName, argsHash, serverId],
        );
        return pending.rows[0];
    }

    /**
     * 재개 때 이 작업·도구의 가장 최근 결정(approved/rejected) — 인자와 무관. 미소비면 소비 표시하고 fresh=true 로 돌려준다.
     * 같은 호출을 다시 만들 수 없는 질문(역할 모델 전환 — 재개는 모델을 다시 부르기 전에 답을 써야 하고, 이미 쓴 답도 다시 적용한다:
     * 전환 상태는 메모리뿐이라 재개가 되살린다)이 쓴다. 경계는 takeoverForCall 과 같다(취소·실패 뒤에 새로 실행하면 앞 답을 쓰지 않는다).
     */
    async takeoverLatestDecisionForTool(taskId: string, toolName: string): Promise<(ApprovalRow & { fresh: boolean }) | undefined> {
        const r = await this.query<ApprovalRow & { fresh: boolean }>(
            `WITH pick AS (
                 SELECT approval_id, consumed_at IS NULL AS fresh FROM agent_task_approvals
                 WHERE task_id = $1 AND tool_name = $2 AND status IN ('approved', 'rejected')
                   AND ${decidedAfterTakeoverBoundarySql('agent_task_approvals', '$1')}
                 ORDER BY decided_at DESC LIMIT 1)
             UPDATE agent_task_approvals a SET consumed_at = COALESCE(a.consumed_at, NOW())
             FROM pick WHERE a.approval_id = pick.approval_id
             RETURNING a.*, pick.fresh`,
            [taskId, toolName],
        );
        return r.rows[0];
    }

    /**
     * 이 작업에서 이 도구로 물어 끝난(대기 중이 아닌) 횟수 — 마지막 취소·실패 전이 뒤에 만든 행만 센다(새로 실행하면 처음부터).
     * 대기 중인 행은 세지 않는다 — 재개가 같은 질문을 다시 낼 때 인자가 같아야 살아 있는 대기 행을 이어받는다(takeoverForCall).
     */
    async countConcludedForTaskTool(taskId: string, toolName: string): Promise<number> {
        const r = await this.query<{ n: string }>(
            `SELECT COUNT(*)::text AS n FROM agent_task_approvals
             WHERE task_id = $1 AND tool_name = $2 AND status <> 'pending' AND ${createdAfterTakeoverBoundarySql('agent_task_approvals', '$1')}`,
            [taskId, toolName],
        );
        return Number(r.rows[0]?.n ?? 0) || 0;
    }

    /** 이 작업의 승인 행 — 이미 끝난 것까지(돌려주기 재시도가 앞 결과를 확인한다) */
    async getForTask(approvalId: string, taskId: string): Promise<(ApprovalRow & { expired: boolean }) | undefined> {
        const r = await this.query<ApprovalRow & { expired: boolean }>(
            'SELECT *, (expires_at <= NOW()) AS expired FROM agent_task_approvals WHERE approval_id = $1 AND task_id = $2', [approvalId, taskId]);
        return r.rows[0];
    }

    /** 브라우저를 돌려주며 함께 보낸 답 — 기다리는 질문에만 한 번 저장한다. 미소비로 남긴다(결과 스텝 저장 뒤 markConsumed) */
    async answerBrowserHandoff(approvalId: string, taskId: string, text: string, decidedBy: string): Promise<boolean> {
        const r = await this.query(
            `UPDATE agent_task_approvals SET status = 'approved', answer_text = $3, decided_at = NOW(), decided_by = $4
             WHERE approval_id = $1 AND task_id = $2 AND status = 'pending' AND expires_at > NOW() AND ${BROWSER_HANDOFF_SQL}`,
            [approvalId, taskId, text, decidedBy]);
        return (r.rowCount ?? 0) > 0;
    }

    async markConsumed(approvalId: string): Promise<void> {
        await this.query('UPDATE agent_task_approvals SET consumed_at = NOW() WHERE approval_id = $1 AND consumed_at IS NULL', [approvalId]);
    }

    /** 결과가 이미 저널에 있는 호출의 남은 결정을 닫는다 — 나중에 같은 질문을 다시 할 때 옛 답이 쓰이지 않게 */
    async consumeDecidedForCall(taskId: string, toolName: string, argsHash: string): Promise<void> {
        await this.query(
            `UPDATE agent_task_approvals SET consumed_at = NOW()
             WHERE task_id = $1 AND tool_name = $2 AND args_hash = $3 AND status IN ('approved', 'rejected') AND consumed_at IS NULL`,
            [taskId, toolName, argsHash]);
    }

    /** 주차(F16.7) — 질문형 승인의 만료를 연장해 pending 으로 남긴다(작업은 paused 로 실행 슬롯 반납). */
    async extendPending(approvalId: string, extendMs: number): Promise<boolean> {
        const r = await this.query(
            `UPDATE agent_task_approvals SET expires_at = NOW() + make_interval(secs => $2) WHERE approval_id = $1 AND status = 'pending'`,
            [approvalId, extendMs / 1000],
        );
        return (r.rowCount ?? 0) > 0;
    }

    /** 작업에서 사용자가 거절한 승인 — 완료 판정(goal judge)이 "사용자가 뺀 동작"을 목표에서 제외하는 데 쓴다. 오래된 순. */
    async listRejectedForTask(taskId: string, limit = 20): Promise<Array<Pick<ApprovalRow, 'tool_name' | 'args' | 'answer_text'>>> {
        const r = await this.query<Pick<ApprovalRow, 'tool_name' | 'args' | 'answer_text'>>(
            `SELECT tool_name, args, answer_text FROM agent_task_approvals
             WHERE task_id = $1 AND status = 'rejected'
             ORDER BY decided_at ASC NULLS LAST, created_at ASC LIMIT $2`,
            [taskId, limit],
        );
        return r.rows;
    }

    /**
     * 작업 종료 시 아직 쓰지 않은 결정을 닫는다 — 자리가 없어 주차로 넘긴 결정(미소비)이 취소된 작업의 재실행에서 쓰이지 않게.
     * 미소비 승인은 aborted, 미소비 거절은 상태를 둔 채 소비 표시(완료 판정의 listRejectedForTask 에는 남는다, Fable r4 P2).
     * 이미 소비된 행·pending 은 그대로다.
     */
    async voidUnconsumedForTask(taskId: string): Promise<void> {
        await this.query(
            `UPDATE agent_task_approvals
                SET status = CASE WHEN status = 'approved' THEN 'aborted' ELSE status END,
                    consumed_at = CASE WHEN status = 'rejected' THEN NOW() ELSE consumed_at END
              WHERE task_id = $1 AND status IN ('approved', 'rejected') AND consumed_at IS NULL`,
            [taskId],
        );
    }

    /** 작업 종료 시 남은 pending 을 정리 — 승인함에 죽은 요청이 남지 않게. */
    async expirePendingForTask(taskId: string, status: 'expired' | 'aborted' = 'aborted'): Promise<void> {
        await this.query(
            `UPDATE agent_task_approvals SET status = $2, decided_at = NOW() WHERE task_id = $1 AND status = 'pending'`,
            [taskId, status],
        );
    }
}
