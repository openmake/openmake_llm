/**
 * 승인을 묻는 호출 하나 — 같은 호출(task+tool+인자)을 다른 서버로 다시 물으면 앞의 대기를 끝낸다.
 *
 * @module services/task-sandbox/approval-call
 */
import type { ApprovalServer } from '../../tool-contract/canonical-tool-name';

export interface ApprovalCall { key: string; serverId: string | null }

export function approvalCallOf(input: { taskId: string; toolName: string; server?: ApprovalServer | null }, argsHash: string): ApprovalCall {
    return { key: `${input.taskId}:${input.toolName}:${argsHash}`, serverId: input.server?.serverId ?? null };
}

interface Waiting { call: ApprovalCall; resolve: (r: { decision: 'rejected'; reason: 'timeout'; waitedMs: number }) => void }

/** 같은 호출을 다른 서버로 물어 둔 대기를 답 없이 끝낸다 — 저장된 행은 저장소가 이미 닫았다(server_changed). 닫힌 카드의 답으로 실행하지 않는다. */
export function retireOtherServers(waiters: Iterable<Waiting>, call: ApprovalCall): void {
    for (const w of [...waiters]) {
        if (w.call.key === call.key && w.call.serverId !== call.serverId) w.resolve({ decision: 'rejected', reason: 'timeout', waitedMs: 0 });
    }
}
