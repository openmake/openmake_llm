/**
 * 공유 샌드박스 브라우저 호출의 실행 판정 규칙(PURE) — 호출 기록·세션 행·데몬 응답만 보고 다음 단계를 정한다.
 *
 * DB·docker 를 모르는 순수 함수라 저장소(agent-task-browser-repository)와 실행 흐름이 같은 판정을 쓴다.
 *
 * @module utils/browser-call-rules
 */
import { classifyBrowserAction, flattenBrowserActions } from '@openmake/config';
import { hashToolArgs } from './args-hash';

export type BrowserNotRunReason =
    | 'user_control' | 'stale_screen' | 'user_takeover' | 'unresolved_write'
    | 'prior_running' | 'record_failed' | 'capacity' | 'task_ended';
export type BrowserCallState = 'planned' | 'not_run' | 'running' | 'done' | 'failed' | 'unknown';
export type BrowserSessionControl = 'agent' | 'handing_over' | 'user';
export type BrowserEpochReason = 'start' | 'restart' | 'takeover';

export interface BrowserActionSpec {
    actions: readonly unknown[];
    allowlist?: readonly string[];
}

export function hasBrowserWrite(actions: readonly unknown[]): boolean {
    return flattenBrowserActions(actions).some((action) => {
        const kind = classifyBrowserAction(action);
        return kind !== 'observe' && kind !== 'navigate' && kind !== 'upload';
    });
}

export function hashBrowserSpec(spec: BrowserActionSpec): string {
    return hashToolArgs({ actions: spec.actions, allowlist: [...new Set(spec.allowlist)].sort() });
}

type CallNotice =
    | { kind: 'not_run'; reason: BrowserNotRunReason };

export function checkBrowserCall(
    call: { state: BrowserCallState; reason: string | null } | undefined,
    hasWrite: boolean,
    checkpointSaved: boolean,
): CallNotice | { kind: 'return_saved'; state: 'not_run' | 'failed' | 'unknown'; reason: string | null }
    | { kind: 'query_result'; state: 'running' | 'done' }
    | { kind: 'check_session' } {
    if (!call) return { kind: 'not_run', reason: 'record_failed' };
    switch (call.state) {
        case 'not_run':
        case 'failed':
        case 'unknown':
            return { kind: 'return_saved', state: call.state, reason: call.reason };
        case 'running':
        case 'done':
            return { kind: 'query_result', state: call.state };
        case 'planned':
            return hasWrite && !checkpointSaved
                ? { kind: 'not_run', reason: 'record_failed' }
                : { kind: 'check_session' };
    }
}

export function checkBrowserScreen(
    session: { control: BrowserSessionControl; epoch: number; epoch_reason: BrowserEpochReason; takeover_epoch: number },
    seenEpoch: number,
    firstAction: unknown,
): { kind: 'check_unresolved' } | CallNotice {
    if (session.control !== 'agent') return { kind: 'not_run', reason: 'user_control' };
    const startsWithGoto = !!firstAction && typeof firstAction === 'object'
        && 'type' in firstAction && firstAction.type === 'goto';
    if (seenEpoch === session.epoch || (seenEpoch >= session.takeover_epoch
        && (session.epoch_reason === 'start' || startsWithGoto))) {
        return { kind: 'check_unresolved' };
    }
    return { kind: 'not_run', reason: 'stale_screen' };
}

export function checkBrowserUnresolved(
    hasWrite: boolean,
    unresolvedIds: readonly string[],
    approval: 'pending' | 'approved' | 'denied',
): { kind: 'claim' } | { kind: 'request_approval'; unresolvedIds: readonly string[] } | CallNotice {
    if (!hasWrite || !unresolvedIds.length || approval === 'approved') return { kind: 'claim' };
    return approval === 'denied'
        ? { kind: 'not_run', reason: 'unresolved_write' }
        : { kind: 'request_approval', unresolvedIds };
}

export type BrowserActionResult = {
    status: 'done' | 'failed' | 'not_run' | 'unknown';
    results?: readonly BrowserActionResult[];
};

type BrowserKnownOutcome =
    | { state: 'done' | 'failed'; unresolved: false }
    | { state: 'unknown'; unresolved: true };

export type BrowserRunningOutcome = BrowserKnownOutcome
    | { state: 'not_run'; unresolved: false; reason: 'user_takeover' | 'record_failed' | 'task_ended' };

export function browserActionOutcome(results: readonly BrowserActionResult[]): BrowserKnownOutcome {
    const unknown = results.some((item) =>
        item.status === 'unknown' || (item.results && browserActionOutcome(item.results).unresolved));
    return unknown ? { state: 'unknown', unresolved: true } : { state: 'done', unresolved: false };
}

// timeout = 전송 시간 초과. 데몬이 없다는 뜻이 아니므로 다시 조회한다(unavailable 은 데몬이 없음이 확인된 것).
export type DaemonResult =
    | { state: 'unavailable' | 'stale_owner' | 'stale_epoch' | 'timeout' }
    | { state: 'missing' | 'running'; instanceId: string; epoch: number }
    | { state: 'done'; instanceId: string; epoch: number; results: readonly BrowserActionResult[] };

export function decideBrowserResult(
    call: { state: 'running' | 'done'; spec_hash: string; instance_id: string; epoch: number },
    specHash: string,
    hasWrite: boolean,
    reply: DaemonResult,
): { kind: 'hash_mismatch' | 'stop' | 'poll' | 'retry_run' | 'result_lost' | 'use_saved_result' }
    | { kind: 'finish'; outcome: BrowserRunningOutcome } {
    if (call.spec_hash !== specHash) return { kind: 'hash_mismatch' };
    if (reply.state === 'stale_owner') return { kind: 'stop' };
    if (reply.state === 'stale_epoch' || reply.state === 'timeout') return { kind: 'poll' };
    if (!('instanceId' in reply) || reply.instanceId !== call.instance_id) {
        if (call.state === 'done') return { kind: 'result_lost' };
        return { kind: 'finish', outcome: hasWrite
            ? { state: 'unknown', unresolved: true }
            : { state: 'failed', unresolved: false } };
    }
    if (call.state === 'done') {
        return { kind: reply.state === 'done' ? 'use_saved_result' : 'result_lost' };
    }
    if (reply.state === 'done') return { kind: 'finish', outcome: browserActionOutcome(reply.results) };
    if (reply.state === 'missing') {
        if (reply.epoch > call.epoch) {
            return { kind: 'finish', outcome: { state: 'not_run', unresolved: false, reason: 'user_takeover' } };
        }
        // 같은 세대에서는 첫 run 이 아직 도착하지 않았을 수 있다.
        if (reply.epoch === call.epoch) return { kind: 'retry_run' };
    }
    return { kind: 'poll' };
}
