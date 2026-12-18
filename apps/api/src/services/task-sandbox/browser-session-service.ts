/**
 * 공유 샌드박스 브라우저의 세션 관리(에이전트 쪽) — 열기·다시 열기·소유 번호·init·대조·동시 실행 자리.
 *
 * 실행(시작·재개)마다 하나를 만든다. 처음 쓸 때 소유 번호를 올리고 데몬이 받은 것을 확인한 뒤(ping) 끝나지 않은 호출을
 * 대조한다 — 이전 서버(또는 이전 실행)가 보낸 명령은 그 뒤로 데몬과 DB 가 거절한다. 컨테이너 존재는 docker 가, 제어권과
 * 세대는 DB 가 기준이다. 로그인 상태 저장·유휴 정리·자리 비우기는 수명 모듈(browser-lifecycle)이 hooks 로 넣는다.
 *
 * @module services/task-sandbox/browser-session-service
 */
import { BROWSER_CALL } from '../../config/agent-task-browser-web';
import { getPool } from '../../data/models/unified-database';
import {
    AgentTaskBrowserRepository, type BrowserFence, type BrowserSessionRow,
} from '../../data/repositories/agent-task-browser-repository';
import { decideBrowserResult, type BrowserRunningOutcome } from '../../utils/browser-call-rules';
import { createLogger } from '../../utils/logger';
import {
    BrowserDaemonError, ensureBrowserDaemon, sendBrowserDaemonCommand, toDaemonResult,
    type BrowserDaemonCommand, type BrowserDaemonFence, type BrowserDaemonIdentity, type BrowserDaemonOutcome,
} from './browser-daemon-client';
import type { BrowserScreen } from './browser-call-output';
import { isBrowserCallInFlight } from './browser-running-calls';

const logger = createLogger('SharedBrowser');

export type BrowserRepoPort = Pick<AgentTaskBrowserRepository,
    'getSession' | 'getCall' | 'openSession' | 'claimOwner' | 'recordInstance' | 'markNotRun' | 'startCall' | 'finishCall'
    | 'recordObservation' | 'listUnresolved' | 'listRunningCalls' | 'recordLastUrl'>;

export interface BrowserDaemonPort {
    send: (taskId: string, fence: BrowserDaemonFence, command: BrowserDaemonCommand) => Promise<BrowserDaemonOutcome>;
    ensure: (taskId: string, fence: BrowserDaemonFence) => Promise<BrowserDaemonIdentity>;
}

/** 수명 모듈(browser-lifecycle)이 넣는 훅 — 없으면 로그인 상태 없이 열고, 자리를 비우지 않고 기다린다 */
export interface SharedBrowserHooks {
    /** 새로 여는 브라우저에 넣을 로그인 상태(비공개 폴더의 state.json). 없으면 undefined */
    loadLoginState?: (taskId: string) => Promise<unknown | undefined>;
    /** 호출이 끝나고 결과 스텝이 저장된 뒤 — 로그인 상태 저장 시점 */
    afterCall?: (taskId: string) => void;
    /** 자리가 없을 때 에이전트 제어 중 가장 오래 쉰 다른 작업의 브라우저를 상태 저장 뒤 내린다 — 내렸으면 true(releaseBrowserSlot 포함) */
    evictIdle?: (exceptTaskId: string, holders: ReadonlyArray<{ taskId: string; lastUsedAt: number }>) => Promise<boolean>;
    /** 다시 뜬 서버의 첫 자리 배정 전 — 실제로 떠 있는 컨테이너를 holdBrowserSlot 으로 적는다 */
    restoreSlots?: () => Promise<void>;
}

let hooks: SharedBrowserHooks = {};
export function setSharedBrowserHooks(next: SharedBrowserHooks): void { hooks = next; }
export function getSharedBrowserHooks(): SharedBrowserHooks { return hooks; }

// ── 동시 실행 자리(이 서버 기준). 다시 뜬 서버는 첫 배정 전에 실제 컨테이너로 복원한다(hooks.restoreSlots) ──
const slots = new Map<string, number>();
let restored: Promise<void> | undefined;
/** 데몬을 띄우지 못해 이 작업의 컨테이너가 남지 않는 실패 — 자리를 바로 돌려준다 */
const NO_CONTAINER_CODES: ReadonlySet<BrowserDaemonError['code']> = new Set(['start_failed', 'not_ready', 'foreign']);

/**
 * 첫 자리 배정 전에 한 번 — 떠 있는 컨테이너를 자리로 적는다. 다시 뜬 서버가 빈 기록으로 상한을 넘겨 더 띄우지 않게 한다.
 * docker 를 읽지 못하면 그대로 진행한다(1분 점검이 맞춘다).
 */
function restoreSlotsOnce(): Promise<void> {
    if (!hooks.restoreSlots) return Promise.resolve();
    restored ??= hooks.restoreSlots().catch((e: unknown) => {
        logger.warn(`브라우저 자리 복원 실패(점검이 다시 맞춘다): ${e instanceof Error ? e.message : String(e)}`);
    });
    return restored;
}

export function releaseBrowserSlot(taskId: string): void { slots.delete(taskId); }
export function browserSlotHolders(): Array<{ taskId: string; lastUsedAt: number }> {
    return [...slots].map(([taskId, lastUsedAt]) => ({ taskId, lastUsedAt }));
}
/** 상한과 상관없이 자리를 적는다 — 사용자의 넘겨받기(기다리지 않는다)와 이미 떠 있는 컨테이너. 넘친 만큼은 점검이 쉬는 것부터 내린다 */
export function holdBrowserSlot(taskId: string, lastUsedAt = Date.now()): void { slots.set(taskId, lastUsedAt); }
/** 시험 전용 — restore 를 주면 다음 배정 때 그것으로 복원한다(주지 않으면 복원을 마친 것으로 둔다) */
export function resetBrowserSlotsForTest(restore = false): void {
    slots.clear();
    restored = restore ? undefined : Promise.resolve();
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function acquireBrowserSlot(
    taskId: string, opts: { signal?: AbortSignal; waitMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
    const deadline = Date.now() + (opts.waitMs ?? BROWSER_CALL.CAPACITY_WAIT_MS);
    await restoreSlotsOnce();
    for (;;) {
        if (slots.has(taskId) || slots.size < BROWSER_CALL.MAX_DAEMONS) {
            slots.set(taskId, Date.now());
            return true;
        }
        if (hooks.evictIdle && await hooks.evictIdle(taskId, browserSlotHolders()).catch(() => false) && slots.size < BROWSER_CALL.MAX_DAEMONS) continue;
        if (opts.signal?.aborted || Date.now() >= deadline) return false;
        await (opts.sleep ?? defaultSleep)(BROWSER_CALL.POLL_MS);
    }
}

export type EnsureOutcome =
    | { kind: 'ready'; session: BrowserSessionRow; reopened: boolean }
    | { kind: 'control'; session: BrowserSessionRow }
    | { kind: 'not_run'; reason: 'capacity' | 'task_ended' | 'record_failed' }
    | { kind: 'owner_lost' }
    | { kind: 'failed'; message: string };

/** 아직 브라우저를 연 적이 없는 세션 — 첫 시작은 세대를 올리지 않는다(올리면 같은 응답의 호출이 화면 규칙에 걸린다) */
function pristine(row: BrowserSessionRow): boolean {
    return row.instance_id === null && row.epoch_reason === 'start' && row.observed_epoch === 0;
}

export const fenceOf = (row: BrowserFence): BrowserDaemonFence => ({ ownerGeneration: row.owner_generation, epoch: row.epoch });

/** 세션을 준비하다 경합이 이어질 때 다시 읽는 상한 */
export const MAX_PREPARE_ATTEMPTS = 3;

/** 그 사이 세대가 올라갔다 — 실패가 아니라 경합이다 */
export const isStaleEpoch = (out: BrowserDaemonOutcome): boolean => out.kind === 'reply' && out.reply.error === 'stale_epoch';
export const describeOutcome = (out: BrowserDaemonOutcome): string => (out.kind === 'reply' ? `거절(${String(out.reply.error).slice(0, 40)})` : out.kind);

/** 초기화되지 않은 데몬에 로그인 상태와 시작 주소로 init 을 보낸다 — 에이전트와 넘겨받기가 함께 쓴다 */
export async function initBrowserDaemon(
    send: BrowserDaemonPort['send'], row: BrowserSessionRow, url?: string,
): Promise<'ok' | 'conflict' | { message: string }> {
    const state = await hooks.loadLoginState?.(row.task_id).catch(() => undefined);
    const start = url ?? row.last_url ?? undefined;
    const out = await send(row.task_id, fenceOf(row), { op: 'init', ...(state ? { storageState: state } : {}), ...(start ? { url: start } : {}) });
    if (out.kind === 'reply' && out.reply.ok) return 'ok';
    return isStaleEpoch(out) ? 'conflict' : { message: `init ${describeOutcome(out)}` };
}

export class SharedBrowserSession {
    /** 이 실행이 올린 소유 번호 — 더 큰 값이 보이면 다른 실행이 가져간 것이다 */
    private owner: string | null = null;
    readonly repo: BrowserRepoPort;
    private readonly daemon: BrowserDaemonPort;
    readonly sleep: (ms: number) => Promise<void>;

    constructor(readonly taskId: string, deps: { repo?: BrowserRepoPort; daemon?: BrowserDaemonPort; sleep?: (ms: number) => Promise<void> } = {}) {
        this.repo = deps.repo ?? new AgentTaskBrowserRepository(getPool());
        this.daemon = deps.daemon ?? {
            send: (id, fence, command) => sendBrowserDaemonCommand(id, fence, command),
            ensure: (id, fence) => ensureBrowserDaemon(id, fence),
        };
        this.sleep = deps.sleep ?? defaultSleep;
    }

    get ownerGeneration(): string | null { return this.owner; }

    send(fence: BrowserDaemonFence, command: BrowserDaemonCommand): Promise<BrowserDaemonOutcome> {
        return this.daemon.send(this.taskId, fence, command);
    }

    /** 세션 행을 읽고(없으면 첫 세션을 만든다) 이 실행의 소유로 만든다. 행을 읽지 못하면 던진다 */
    private async ownedSession(): Promise<BrowserSessionRow | 'task_ended' | 'owner_lost'> {
        let row = await this.repo.getSession(this.taskId);
        if (!row) {
            row = await this.repo.openSession(this.taskId, { reason: 'start' }) ?? await this.repo.getSession(this.taskId);
            if (!row) return 'task_ended';
        }
        if (this.owner === row.owner_generation) return row;
        if (this.owner !== null && BigInt(row.owner_generation) > BigInt(this.owner)) return 'owner_lost';
        // 다른 경로(넘겨받기 라우트)가 행만 바꾼 경합이면 다시 읽어 한 번 더 올린다
        for (let attempt = 0; attempt < 2; attempt++) {
            const claimed = await this.repo.claimOwner(this.taskId, row.owner_generation);
            if (claimed) {
                this.owner = claimed.owner_generation;
                return claimed;
            }
            row = await this.repo.getSession(this.taskId);
            if (!row) return 'task_ended';
        }
        return 'owner_lost';
    }

    /** 지금 세션 행(이 실행 소유) — 상태 확인·대기용. 실패하면 undefined */
    async current(): Promise<BrowserSessionRow | undefined> {
        try {
            const row = await this.ownedSession();
            return typeof row === 'string' ? undefined : row;
        } catch {
            return undefined;
        }
    }

    /**
     * 3단계 — 에이전트 제어인 세션의 데몬이 떠 있게 한다. 컨테이너가 사라졌거나 바뀌었으면(외부 연결 설정 변경·브라우저만 죽음 포함)
     * restart 세대로 다시 열고 로그인 상태·마지막 주소로 init 한다. 사용자 제어면 데몬을 건드리지 않는다.
     */
    async ensureReady(signal?: AbortSignal, exceptCallId?: string): Promise<EnsureOutcome> {
        for (let attempt = 0; attempt < MAX_PREPARE_ATTEMPTS; attempt++) {
            const outcome = await this.prepare(signal, exceptCallId);
            if (outcome !== 'conflict') return outcome;
        }
        return { kind: 'not_run', reason: 'record_failed' };
    }

    /** 'conflict' — 그 사이 넘겨받기가 시작됐거나 작업이 끝났다. 세션을 다시 읽어 판단한다 */
    private async prepare(signal?: AbortSignal, exceptCallId?: string): Promise<EnsureOutcome | 'conflict'> {
        let row: BrowserSessionRow;
        try {
            const owned = await this.ownedSession();
            if (owned === 'task_ended') return { kind: 'not_run', reason: 'task_ended' };
            if (owned === 'owner_lost') return { kind: 'owner_lost' };
            row = owned;
        } catch {
            return { kind: 'not_run', reason: 'record_failed' };
        }
        if (row.control !== 'agent') return { kind: 'control', session: row };
        if (!await acquireBrowserSlot(this.taskId, { signal, sleep: this.sleep })) return { kind: 'not_run', reason: 'capacity' };
        let daemon: Awaited<ReturnType<BrowserDaemonPort['ensure']>>;
        try {
            daemon = await this.daemon.ensure(this.taskId, fenceOf(row));
        } catch (e) {
            // 띄우지 못해 이 작업의 컨테이너가 없다 — 잡은 자리를 바로 돌려준다(점검을 기다리면 다른 작업이 capacity 로 기다린다).
            // 떠 있지만 응답을 모르는 데몬(unknown·rejected)은 컨테이너가 남아 있으므로 자리를 둔다.
            if (e instanceof BrowserDaemonError && NO_CONTAINER_CODES.has(e.code)) releaseBrowserSlot(this.taskId);
            return { kind: 'failed', message: e instanceof Error ? e.message : String(e) };
        }
        let reopened = false;
        if (daemon.instanceId !== row.instance_id) {
            try {
                if (!pristine(row)) {
                    const restarted = await this.repo.openSession(this.taskId, { reason: 'restart', epoch: row.epoch, owner_generation: row.owner_generation });
                    if (!restarted) return 'conflict';
                    row = restarted;
                    reopened = true;
                }
                const recorded = await this.repo.recordInstance(this.taskId, row, daemon.instanceId);
                if (!recorded) return 'conflict';
                row = recorded;
            } catch {
                return { kind: 'not_run', reason: 'record_failed' };
            }
        }
        if (!daemon.initialized) {
            const init = await initBrowserDaemon(this.daemon.send, row);
            if (init === 'conflict') return 'conflict';
            if (init !== 'ok') return { kind: 'failed', message: init.message };
            // 새로 연 세대의 init 이 이번에 닿았다 — 앞서 실패한 init 이 있었어도 사라진 폼을 이때 알린다
            reopened ||= row.restored;
            if (reopened) logger.info(`[${this.taskId}] 공유 브라우저를 새로 열었습니다(세대 ${row.epoch})`);
        } else if (daemon.paused) {
            // 돌려주기의 resume 이 닿지 않았다 — 멈춘 데몬은 run 을 받기만 하고 실행하지 않는다
            const resumed = await this.send(fenceOf(row), { op: 'resume' });
            if (isStaleEpoch(resumed)) return 'conflict';
            if (resumed.kind !== 'reply' || !resumed.reply.ok) return { kind: 'failed', message: `resume ${describeOutcome(resumed)}` };
        }
        slots.set(this.taskId, Date.now());
        await this.reconcile(row, exceptCallId);
        return { kind: 'ready', session: row, reopened };
    }

    /**
     * 끝나지 않은 호출 대조 — 소유 번호를 데몬이 받은 뒤, 모두 닫힐 때까지 준비할 때마다 다시 읽는다. 지금 호출(재개된 같은 호출)과
     * 이 서버가 결과를 기다리는 호출은 그 실행기가 스스로 조회하므로 건드리지 않는다 — 막 보낸 호출을 "데몬에 없음"으로 닫지 않는다.
     * 액션을 모르므로 쓰기가 있었다고 본다(데몬이 사라졌으면 결과 불명 + 미해결). 결과를 받을 수 있는 호출은 결과대로 닫는다.
     * 데몬에 없는 호출은 미실행이다 — 이전 소유자가 보낸 run 은 늦게 닿아도 이제 거절된다. 아직 실행 중이면 다음에 다시 본다.
     * 이 실행에서 종결 저장에 실패해 남은 호출도 여기서 데몬 결과로 닫힌다(실행기는 그때 ack 를 보내지 않아 결과가 남아 있다).
     * 닫지 못한 호출이 남아 있는 동안 다른 호출의 쓰기는 선점(startCall)이 거절한다 — 같은 제출이 다른 id 로 두 번 나가지 않게.
     */
    async reconcile(row: BrowserSessionRow, exceptCallId?: string): Promise<void> {
        const running = await this.repo.listRunningCalls(this.taskId).catch(() => null);
        if (!running) return;
        for (const call of running) {
            if (call.call_id === exceptCallId || isBrowserCallInFlight(this.taskId, call.call_id)) continue;
            if (!call.spec_hash || !call.instance_id || call.epoch === null) continue;
            const execution = { epoch: call.epoch, instanceId: call.instance_id, specHash: call.spec_hash };
            const reply = toDaemonResult(await this.send(fenceOf(row), { op: 'result', callId: call.call_id, waitMs: 0 }));
            // 쓰기 여부는 선점 때 남긴 값(232) — 모르면(옛 호출) 쓰기로 본다
            const decision = decideBrowserResult({ state: 'running', spec_hash: call.spec_hash, instance_id: call.instance_id, epoch: call.epoch }, call.spec_hash, call.has_write !== false, reply);
            const outcome: BrowserRunningOutcome | null = decision.kind === 'finish' ? decision.outcome
                : decision.kind === 'retry_run' ? { state: 'not_run', unresolved: false, reason: 'record_failed' } : null;
            const saved = outcome
                ? await this.repo.finishCall(this.taskId, call.call_id, row.owner_generation, execution, outcome).catch(() => false) : false;
            if (saved) logger.info(`[${this.taskId}] 끝나지 않은 브라우저 호출 대조: ${outcome!.state}`);
        }
    }

    /**
     * 현재 화면(주소·제목·요소). 사용자 제어 중에는 부르지 않는다. 실패하면 null.
     * 조회가 닿기 전에 사용자가 넘겨받았으면 그 화면은 사용자가 조작 중인 화면이다 — 응답의 세대·instance 와, 응답 뒤 다시 읽은
     * 세션의 제어권·세대·소유·instance 가 조회한 행 그대로일 때만 준다(모델과 작업 기록에 남지 않게 버린다).
     */
    async observe(row: BrowserSessionRow): Promise<BrowserScreen | null> {
        const out = await this.send(fenceOf(row), { op: 'observe' });
        if (out.kind !== 'reply' || !out.reply.ok) return null;
        if (out.reply.epoch !== row.epoch || out.reply.instanceId !== row.instance_id) return null;
        const now = await this.repo.getSession(this.taskId).catch(() => undefined);
        if (!now || now.control !== 'agent' || now.epoch !== row.epoch
            || now.owner_generation !== row.owner_generation || now.instance_id !== row.instance_id) return null;
        const screen = out.reply.screen;
        if (!screen || typeof screen !== 'object') return null;
        const { url, title, elements } = screen as Record<string, unknown>;
        return { url: String(url ?? ''), title: String(title ?? ''), elements: Array.isArray(elements) ? elements : [] };
    }

    /** 4단계 — 사용자가 돌려주기를 기다린다(최대 maxMs). 돌려받았으면 그 세션 행 */
    async waitForAgentControl(maxMs: number, signal?: AbortSignal): Promise<BrowserSessionRow | null> {
        const deadline = Date.now() + maxMs;
        while (Date.now() < deadline && !signal?.aborted) {
            await this.sleep(BROWSER_CALL.POLL_MS);
            const row = await this.current();
            if (row?.control === 'agent') return row;
        }
        return null;
    }
}
