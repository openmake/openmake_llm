/**
 * 이어받기 경계 전이 SQL(r6) — 경계 전이(취소, 재시작 중단이 아닌 실패)와 그 전이 이벤트를 한 문장으로 쓴다.
 * agent-task-repository(updateAgentTask)·agent-task-run-repository(실패 닫기)가 같이 쓴다.
 *
 * @module data/repositories/agent-task-event-sql
 */

/** 이어받기 경계가 아닌 실패 사유 — 서버 재시작으로 끊긴 실패는 재개가 결정을 이어받는다(takeoverForCall). */
const RESTART_FAILURE_REASON = 'server restarted';

/** 이어받기 경계 전이인가 — takeoverForCall 이 기준으로 삼는 전이(취소, 재시작 중단이 아닌 실패). */
export function isTakeoverBoundary(to: string, reason: string | null | undefined): boolean {
    return to === 'cancelled' || (to === 'failed' && reason !== RESTART_FAILURE_REASON);
}

/**
 * 결정이 작업의 마지막 이어받기 경계 전이보다 뒤인가(SQL 조건) — takeoverForCall(이어받기)과 listParkedTasks(has_decision, Fable r4 P2)가
 * 같은 경계를 쓴다. 경계보다 앞선 미소비 결정은 이어받지 않으므로, 스윕도 그 결정으로 재개하지 않는다(재개·주차 반복, 만료 불가 방지).
 * approvalAlias = agent_task_approvals 별칭, taskIdExpr = 작업 id SQL 식.
 */
export function decidedAfterTakeoverBoundarySql(approvalAlias: string, taskIdExpr: string): string {
    return afterTakeoverBoundarySql(`${approvalAlias}.decided_at`, taskIdExpr);
}

/**
 * 주차한 작업을 깨울 결정인가(SQL 조건) — 스윕(has_decision)과 만료(failParkedTask)가 쓴다. 이어받기 경계보다 뒤인 결정이어도, 같은 호출을 다른
 * 서버로 물은 행이 그 결정 뒤에 이미 쓰였거나 아직 답을 기다리면 세지 않는다: 이어받기는 그 결정을 남겨 두므로(그 서버의 호출이 따로 쓸 수 있다)
 * 이것으로 깨우면 재개·주차만 되풀이하고 만료되지 않는다.
 */
export function wakingDecisionSql(approvalAlias: string, taskIdExpr: string): string {
    const a = approvalAlias;
    return `(${decidedAfterTakeoverBoundarySql(a, taskIdExpr)}
                AND NOT EXISTS (SELECT 1 FROM agent_task_approvals n WHERE n.task_id = ${a}.task_id AND n.tool_name = ${a}.tool_name AND n.args_hash = ${a}.args_hash
                    AND n.server_id IS DISTINCT FROM ${a}.server_id
                    AND (n.consumed_at >= ${a}.decided_at OR (n.status = 'pending' AND n.expires_at > NOW()))))`;
}

/** 승인 행을 작업의 마지막 이어받기 경계 전이 뒤에 만들었는가(SQL 조건) — 같은 실행 묶음 안에서 물은 횟수를 셀 때(역할 모델 전환 질문 상한). */
export function createdAfterTakeoverBoundarySql(approvalAlias: string, taskIdExpr: string): string {
    return afterTakeoverBoundarySql(`${approvalAlias}.created_at`, taskIdExpr);
}

function afterTakeoverBoundarySql(columnExpr: string, taskIdExpr: string): string {
    return `${columnExpr} > COALESCE((SELECT MAX(e.created_at) FROM agent_task_events e
                WHERE e.task_id = ${taskIdExpr} AND (e.to_status = 'cancelled' OR (e.to_status = 'failed' AND e.reason IS DISTINCT FROM '${RESTART_FAILURE_REASON}'))),
                '-infinity'::timestamptz)`;
}

/**
 * 경계 전이 + 전이 이벤트를 한 문장으로(r6) — 이벤트는 이어받기 경계라 상태만 바뀌고 이벤트가 빠지면 재시작 뒤 재실행이 취소 전
 * 미소비 승인을 쓴다. 한 문장이라 이벤트 INSERT 가 실패하면 상태 UPDATE 도 함께 실패한다(삼키지 않는다).
 * updateSql 은 `RETURNING o.prev` 로 끝나는 전이 UPDATE. taskId·to·reason 은 SQL 식(파라미터 자리표시자 또는 리터럴).
 * 바뀐 행마다 이벤트 1행 — failed(server restarted)→failed(recovery_limit) 같은 같은 상태 전이도 종전처럼 남긴다(updateAgentTask 의 경계 전이는 표상 자기 전이가 없다). 결과 행은 updateSql 과 같다(prev).
 */
export function withTransitionEventSql(updateSql: string, p: { taskId: string; to: string; reason: string; expireApprovals?: boolean }): string {
    return `WITH u AS (${updateSql}),
         ev AS (INSERT INTO agent_task_events (task_id, from_status, to_status, reason)
                SELECT ${p.taskId}::text, u.prev, ${p.to}::text, ${p.reason}::text FROM u)${p.expireApprovals ? `,
         expired AS (UPDATE agent_task_approvals SET status = 'expired', decided_at = NOW()
                     WHERE task_id = ${p.taskId} AND status = 'pending' AND expires_at <= NOW()
                       AND EXISTS (SELECT 1 FROM u))` : ''}
         SELECT u.prev FROM u`;
}
