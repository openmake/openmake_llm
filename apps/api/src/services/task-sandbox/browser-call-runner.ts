/**
 * 공유 브라우저 호출 실행 — browser 도구와 브라우저 skill_run 의 하나뿐인 진입점(규격 5절 1~8단계).
 *
 * 실행 여부는 호출 기록(agent_task_browser_calls) 하나로 정한다. 같은 호출이 다시 들어와도(재개·재시작) 기록이 running·done 이면
 * 다시 보내지 않고 결과만 조회한다. 사용자 취소만 데몬에 cancel 을 보내고, 서버 종료·소유권 상실은 조회만 멈춘다(행·데몬 그대로).
 * ack·화면 본 세대 기록은 결과 스텝이 저장된 뒤 턴 실행기가 settlement.settle() 로 부른다.
 *
 * @module services/task-sandbox/browser-call-runner
 */
import { BROWSER_CALL, BROWSER_DAEMON } from '../../config/agent-task-browser-web';
import type { TransactionClient } from '../../data/retry-wrapper';
import type { BrowserCallRow, BrowserSessionRow } from '../../data/repositories/agent-task-browser-repository';
import {
    BROWSER_NOT_RUN_PREFIX, BROWSER_POLL_STOPPED_MESSAGE, BROWSER_RESULT_LOST_NOTICE, BROWSER_SPEC_MISMATCH_MESSAGE,
    getBrowserOpenFailedMessage, getBrowserSettledNotice,
} from '../../prompts/agent-task-browser-session';
import {
    checkBrowserCall, checkBrowserScreen, decideBrowserResult, hasBrowserWrite, hashBrowserSpec,
    type BrowserActionSpec, type BrowserNotRunReason, type BrowserRunningOutcome,
} from '../../utils/browser-call-rules';
import { getBrowserCallContext, type BrowserCallContext, type BrowserCallSettlement } from '../../utils/tool-call-context';
import { createLogger } from '../../utils/logger';
import { AgentTaskParked } from '../agent-task/types';
import { abortKindOf } from '../agent-task/shutdown-drain';
import { runNeverAccepted, toDaemonResult, type BrowserDaemonFence, type BrowserDaemonOutcome } from './browser-daemon-client';
import { guardScreen, noticeResult, notRunResult, shapeRunResult, type BrowserRunPayload, type BrowserScreen } from './browser-call-output';
import { getSharedBrowserHooks, type SharedBrowserSession } from './browser-session-service';
import { trackRunningBrowserCall } from './browser-running-calls';
import type { ExecResult } from './executor';

const logger = createLogger('SharedBrowser');

/** 미해결 쓰기 확인 — 명시적 승인만 허가다. 승인 소비는 호출 선점과 같은 트랜잭션에서 한다 */
export interface UnresolvedWriteGate {
    ask: (input: { callId: string; unresolvedIds: readonly string[]; ctx: BrowserCallContext; signal?: AbortSignal }) =>
        Promise<{ decision: 'approved' | 'denied' | 'parked' | 'aborted'; waitedMs: number; consume?: (client: TransactionClient) => Promise<boolean> }>;
}

export interface RunBrowserActionsDeps {
    session: SharedBrowserSession;
    writeShot: (name: string, data: Buffer) => Promise<void>;
    gate: UnresolvedWriteGate;
}

const MAX_CLAIM_ATTEMPTS = 4;
/** 데몬이 run 을 받은 적이 없다 — 다음 호출이 세션 준비(init 다시 보내기)부터 다시 한다 */
const NEVER_ACCEPTED: BrowserRunningOutcome = { state: 'not_run', unresolved: false, reason: 'record_failed' };

export async function runBrowserActions(
    spec: BrowserActionSpec, opts: { signal?: AbortSignal }, deps: RunBrowserActionsDeps,
): Promise<ExecResult> {
    const ctx = getBrowserCallContext();
    const actions = spec.actions;
    // 호출 id·체크포인트 여부를 모르면 실행 여부를 기록할 수 없다 — 실행하지 않는다
    if (!ctx) return notRunResult(actions, 'record_failed');
    const settlement: BrowserCallSettlement = { notRun: false };
    ctx.settlement = settlement;
    const { session } = deps;
    const { repo, taskId } = session;
    const callId = ctx.callId;
    const hasWrite = hasBrowserWrite(actions);
    const specHash = hashBrowserSpec(spec);
    const notRun = (reason: BrowserNotRunReason, extra: Parameters<typeof notRunResult>[2] = {}): ExecResult => {
        settlement.notRun = true;
        return notRunResult(actions, reason, extra);
    };
    const markNotRun = (reason: BrowserNotRunReason) => repo.markNotRun(taskId, callId, reason).catch(() => false);
    /** 화면을 함께 줄 때 — 결과 스텝 저장 뒤 그 세대를 본 것으로 기록한다 */
    const withScreen = (row: BrowserSessionRow, screen: BrowserScreen | null): void => {
        if (!screen) return;
        settlement.settle = async () => { await repo.recordObservation(taskId, row).catch(() => false); };
    };

    // 1. 호출 기록
    let call: BrowserCallRow | undefined;
    try { call = await repo.getCall(taskId, callId); } catch { call = undefined; }
    const recorded = checkBrowserCall(call, hasWrite, ctx.checkpointSaved);
    if (recorded.kind === 'not_run') {
        if (call) await markNotRun(recorded.reason);
        return notRun(recorded.reason);
    }
    if (recorded.kind === 'return_saved') {
        if (recorded.state === 'not_run') return notRun((recorded.reason ?? 'record_failed') as BrowserNotRunReason);
        return noticeResult(getBrowserSettledNotice(recorded.state));
    }
    if (recorded.kind === 'query_result') {
        // 같은 id 로 다른 액션이 들어왔다 — 실행도, 앞 결과의 재사용도 하지 않는다
        if (call!.spec_hash !== specHash) return noticeResult(BROWSER_SPEC_MISMATCH_MESSAGE);
        const owner = (await session.current())?.owner_generation;
        if (!owner) return noticeResult(BROWSER_POLL_STOPPED_MESSAGE);
        return awaitResult(call!, owner, { restored: false, firstRun: false });
    }
    const planned = call!;

    // 3~7. 세션·제어권·화면·미해결 쓰기를 확인하고 실행을 선점한다
    let reopened = false;
    let approval: { ids: readonly string[]; consume: (client: TransactionClient) => Promise<boolean> } | null = null;
    for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
        const ready = await session.ensureReady(opts.signal, callId);
        // 준비(슬롯 대기·데몬 기동)와 승인 대기 사이에 중단됐을 수 있다 — 선점하기 전에 확인한다
        const stopped = await stopBeforeClaim();
        if (stopped) return stopped;
        if (ready.kind === 'owner_lost') return noticeResult(BROWSER_POLL_STOPPED_MESSAGE);
        if (ready.kind === 'not_run') {
            await markNotRun(ready.reason);
            return notRun(ready.reason);
        }
        if (ready.kind === 'failed') {
            // 행은 planned 로 남긴다 — 실행하지 않았으므로 재개 때 다시 시도해도 안전하다
            settlement.notRun = true;
            return noticeResult(`${BROWSER_NOT_RUN_PREFIX} ${getBrowserOpenFailedMessage(ready.message)}`);
        }
        if (ready.kind === 'control') return userControl();
        const row = ready.session;
        reopened ||= ready.reopened;
        // 5. 화면 규칙
        const screen = checkBrowserScreen(row, planned.seen_epoch, actions[0]);
        if (screen.kind === 'not_run') {
            if (screen.reason === 'user_control') return userControl();
            await markNotRun(screen.reason);
            const seen = await guardScreen(await session.observe(row));
            withScreen(row, seen);
            return notRun(screen.reason, { screen: seen, restored: reopened });
        }
        // 6. 미해결 쓰기 — 쓰기가 든 호출만 확인한다(읽기는 허용)
        let unresolved: string[] = [];
        if (hasWrite) {
            try { unresolved = await repo.listUnresolved(taskId); } catch {
                await markNotRun('record_failed');
                return notRun('record_failed');
            }
        }
        if (unresolved.length && !(approval && sameIds(approval.ids, unresolved))) {
            const answer = await deps.gate.ask({ callId, unresolvedIds: unresolved, ctx, signal: opts.signal });
            ctx.onWaited(answer.waitedMs);
            if (answer.decision === 'parked') throw new AgentTaskParked();
            // 대기 중 중단 — 결정이 아니므로 기록하지 않는다(재개 때 다시 묻는다)
            if (answer.decision === 'aborted') return noticeResult(BROWSER_POLL_STOPPED_MESSAGE);
            if (answer.decision !== 'approved' || !answer.consume) {
                await markNotRun('unresolved_write');
                return notRun('unresolved_write');
            }
            approval = { ids: unresolved, consume: answer.consume };
            continue; // 기다리는 동안 바뀌었을 수 있다 — 3단계부터 다시 본다
        }
        // 7. 선점(제어권·세대·instance 확인, 승인 소비, 미해결 표시 해제) 뒤 run
        let started: Awaited<ReturnType<typeof repo.startCall>>;
        try {
            started = await repo.startCall({
                taskId, callId, epoch: row.epoch, owner_generation: row.owner_generation, instanceId: row.instance_id ?? '',
                specHash, firstAction: actions[0], hasWrite,
                ...(unresolved.length && approval ? { approval: { unresolvedIds: approval.ids, consume: approval.consume } } : {}),
            });
        } catch {
            await markNotRun('record_failed');
            return notRun('record_failed');
        }
        if (started === 'approval_required') { approval = null; continue; }
        if (started === 'conflict') continue;
        if (started === 'prior_running') {
            // 앞서 보낸 호출의 결과를 대조로도 확인하지 못했다 — 그 호출이 제출됐을 수 있으므로 다른 id 의 쓰기를 보내지 않는다
            await markNotRun('prior_running');
            return notRun('prior_running');
        }
        const running: BrowserCallRow = { ...planned, state: 'running', spec_hash: specHash, epoch: row.epoch, instance_id: row.instance_id };
        return awaitResult(running, row.owner_generation, { restored: reopened, firstRun: true });
    }
    logger.warn(`[${taskId}] 브라우저 호출 선점이 거듭 어긋났습니다 — 실행하지 않음`);
    await markNotRun('record_failed');
    return notRun('record_failed');

    /** 선점 전 중단 — 사용자 취소는 실행하지 않음으로 닫고, 종료·소유권 상실은 행을 planned 로 두고 멈춘다(재개가 다시 판단) */
    async function stopBeforeClaim(): Promise<ExecResult | null> {
        const stop = abortKindOf(opts.signal);
        if (!stop) return null;
        if (stop !== 'cancel') return noticeResult(BROWSER_POLL_STOPPED_MESSAGE);
        await markNotRun('task_ended');
        return notRun('task_ended');
    }

    /** 4단계 — 먼저 미실행으로 기록하고 돌려받기를 기다린다. 돌려받았으면 현재 화면을 준다 */
    async function userControl(): Promise<ExecResult> {
        if (!await markNotRun('user_control')) {
            const now = await repo.getCall(taskId, callId).catch(() => undefined);
            if (now?.state !== 'not_run') return notRun('record_failed');
        }
        const waitedFrom = Date.now();
        const back = await session.waitForAgentControl(BROWSER_CALL.CONTROL_WAIT_MS, opts.signal);
        ctx!.onWaited(Date.now() - waitedFrom);
        if (!back) return notRun('user_control');
        const ready = await session.ensureReady(opts.signal, callId);
        const seen = ready.kind === 'ready' ? await guardScreen(await session.observe(ready.session)) : null;
        if (ready.kind === 'ready') withScreen(ready.session, seen);
        return notRun('user_control', { screen: seen, returned: true, restored: ready.kind === 'ready' && ready.reopened });
    }

    /** 8단계 — (처음 선점한 호출이면 run 을 보내고) 결과를 15초씩 기다리며 되풀이한다 */
    async function awaitResult(row: BrowserCallRow, owner: string, entry: { restored: boolean; firstRun: boolean }): Promise<ExecResult> {
        const { restored } = entry;
        if (!row.spec_hash || !row.instance_id || row.epoch === null) return noticeResult(BROWSER_RESULT_LOST_NOTICE);
        const execution = { epoch: row.epoch, instanceId: row.instance_id, specHash: row.spec_hash };
        const fence = { ownerGeneration: owner, epoch: row.epoch };
        const state = row.state === 'done' ? 'done' as const : 'running' as const;
        const callRow = { state, spec_hash: row.spec_hash, instance_id: row.instance_id, epoch: row.epoch };
        const startedAt = Date.now();
        let deadline = startedAt + BROWSER_CALL.CALL_TIMEOUT_MS;
        let cancelSent = false;
        const untrack = trackRunningBrowserCall(taskId, callId, hasWrite);
        try {
            if (entry.firstRun) {
                // 보내기 직전 — 선점 트랜잭션을 기다리는 동안 중단됐으면 데몬은 이 호출을 받은 적이 없다.
                // 사용자 취소는 실행하지 않음으로 닫는다(취소 뒤에 클릭이 시작되지 않게). 종료·소유권 상실은 재개·대조가 정한다
                const stop = abortKindOf(opts.signal);
                if (stop === 'cancel') return await finish({ state: 'not_run', unresolved: false, reason: 'task_ended' }, null);
                if (stop) return noticeResult(BROWSER_POLL_STOPPED_MESSAGE);
                if (await sendRun(false)) return await finish(NEVER_ACCEPTED, null);
            }
            for (;;) {
                const stop = abortKindOf(opts.signal);
                if (stop === 'shutdown' || stop === 'ownership') return noticeResult(BROWSER_POLL_STOPPED_MESSAGE);
                if ((stop === 'cancel' || Date.now() >= deadline) && !cancelSent && state === 'running') {
                    // 사용자 취소·호출 상한 — 진행 중 액션 뒤에 멈추게 하고 그 결과를 받는다
                    cancelSent = true;
                    deadline = Date.now() + BROWSER_CALL.CANCEL_GRACE_MS;
                    await session.send(fence, { op: 'cancel', callId });
                } else if (Date.now() >= deadline) {
                    // 데몬이 끝내 결과를 주지 않는다 — 결과 불명으로 닫는다(다시 실행하지 않는다)
                    return finish(hasWrite ? { state: 'unknown', unresolved: true } : { state: 'failed', unresolved: false }, null);
                }
                const waitMs = Math.max(0, Math.min(BROWSER_DAEMON.WAIT_MAX_MS, deadline - Date.now()));
                const outcome = await pollResult(fence, waitMs);
                if (!outcome) continue;
                const reply = toDaemonResult(outcome);
                const decision = decideBrowserResult(callRow, specHash, hasWrite, reply);
                switch (decision.kind) {
                    case 'hash_mismatch': return noticeResult(BROWSER_SPEC_MISMATCH_MESSAGE);
                    case 'stop': return noticeResult(BROWSER_POLL_STOPPED_MESSAGE);
                    case 'poll':
                        // 실행 중이면 데몬이 기다렸다 답한 것이고, 그 밖에는 바로 돌아온 응답이다 — 연달아 묻지 않는다
                        if (reply.state !== 'running') await rest();
                        continue;
                    case 'retry_run':
                        // 같은 세대의 missing — 첫 run 이 늦을 수 있다. 같은 id 로 다시 보내면 데몬이 중복을 거른다.
                        // 멈추라고 한 뒤에는 보내지 않는다 — 받은 적 없는 호출을 취소 뒤에 실행시키게 된다
                        if (!cancelSent && await sendRun(true)) return await finish(NEVER_ACCEPTED, null);
                        await rest();
                        continue;
                    case 'result_lost': return noticeResult(BROWSER_RESULT_LOST_NOTICE);
                    case 'use_saved_result': return deliver(payloadOf(outcome), { restored, startedAt, owner, epoch: execution.epoch });
                    case 'finish': return finish(decision.outcome, decision.outcome.state === 'done' || decision.outcome.state === 'unknown' ? payloadOf(outcome) : null);
                }
            }
        } finally {
            untrack();
        }

        /** run 을 보낸다 — 이 호출이 접수된 적 없음이 확실하면 true. 응답을 모르면 조회가 정한다 */
        async function sendRun(resend: boolean): Promise<boolean> {
            const out = await session.send(fence, { op: 'run', callId, specHash, actions, ...(spec.allowlist ? { allowlist: spec.allowlist } : {}) });
            return runNeverAccepted(out, execution.instanceId, resend);
        }

        /** 결과 조회는 길게 기다린다 — 그 사이 취소·종료가 오면 기다림만 버린다(조회는 읽기라 늦은 응답을 버려도 된다) */
        function pollResult(at: BrowserDaemonFence, waitMs: number): Promise<BrowserDaemonOutcome | null> {
            return untilAbort(session.send(at, { op: 'result', callId, waitMs }));
        }

        function rest(): Promise<unknown> {
            return untilAbort(session.sleep(BROWSER_CALL.POLL_MS));
        }

        /** 이미 중단된 뒤(취소를 보내고 결과를 기다리는 중)에는 끝까지 기다린다 */
        function untilAbort<T>(work: Promise<T>): Promise<T | null> {
            const signal = opts.signal;
            if (!signal || signal.aborted) return work;
            return new Promise((resolve, reject) => {
                const onAbort = () => resolve(null);
                signal.addEventListener('abort', onAbort, { once: true });
                work.then(
                    (o) => { signal.removeEventListener('abort', onAbort); resolve(o); },
                    (e: unknown) => { signal.removeEventListener('abort', onAbort); reject(e); },
                );
            });
        }

        async function finish(outcomeToSave: BrowserRunningOutcome, payload: BrowserRunPayload | null): Promise<ExecResult> {
            const saved = await repo.finishCall(taskId, callId, owner, execution, outcomeToSave).catch(() => false);
            if (!saved) {
                // 강제 인계 등으로 이미 닫혔다 — 기록된 상태를 따른다
                const now = await repo.getCall(taskId, callId).catch(() => undefined);
                if (now?.state === 'failed' || now?.state === 'unknown') return noticeResult(getBrowserSettledNotice(now.state));
                // 종결을 기록하지 못했다(아직 running 이거나 읽지 못함) — 결과를 넘기지 않아 ack 도 나가지 않는다.
                // 데몬 결과가 남아 있어야 다음 준비의 대조가 이 호출을 결과대로(쓰기면 미해결로) 닫고, 그 전에는 다른 쓰기의 선점이 거절된다
                if (now?.state !== outcomeToSave.state) return noticeResult(BROWSER_POLL_STOPPED_MESSAGE);
            }
            if (outcomeToSave.state === 'not_run') {
                settlement.notRun = true;
                return notRunResult(actions, outcomeToSave.reason);
            }
            if (!payload) return noticeResult(getBrowserSettledNotice(outcomeToSave.state === 'done' ? 'failed' : outcomeToSave.state));
            return deliver(payload, { restored, startedAt, owner, epoch: execution.epoch });
        }
    }

    async function deliver(
        payload: BrowserRunPayload | null, at: { restored: boolean; startedAt: number; owner: string; epoch: number },
    ): Promise<ExecResult> {
        if (!payload) return noticeResult(BROWSER_RESULT_LOST_NOTICE);
        const shaped = await shapeRunResult(payload, { durationMs: Date.now() - at.startedAt, restored: at.restored, writeShot: deps.writeShot });
        if (shaped.finalUrl) await repo.recordLastUrl(taskId, at.owner, shaped.finalUrl).catch(() => false);
        settlement.settle = async () => {
            // 결과 스텝이 저장된 뒤에만 — 그 전에 죽으면 재개가 같은 결과를 다시 받아야 한다
            await session.send({ ownerGeneration: at.owner, epoch: at.epoch }, { op: 'ack', callId });
            if (!shaped.masked) await repo.recordObservation(taskId, { epoch: at.epoch, owner_generation: at.owner }).catch(() => false);
            getSharedBrowserHooks().afterCall?.(taskId);
        };
        return shaped.exec;
    }
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
    const set = new Set(a);
    return a.length === b.length && b.every((id) => set.has(id));
}

function payloadOf(outcome: Awaited<ReturnType<SharedBrowserSession['send']>>): BrowserRunPayload | null {
    if (outcome.kind !== 'reply' || outcome.reply.state !== 'done') return null;
    const result = outcome.reply.result as BrowserRunPayload | undefined;
    return result && Array.isArray(result.results) ? result : null;
}
