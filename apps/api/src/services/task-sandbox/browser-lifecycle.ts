/**
 * 공유 브라우저의 수명 — 로그인 상태 저장, 유휴 종료·무활동 반환, 작업이 끝난 뒤의 종료, 주인 없는 컨테이너 정리.
 *
 * 제어권과 활동 시각은 DB, 컨테이너 존재는 docker 가 기준이라 서버를 다시 띄우거나 여럿 띄워도 점검이 이어진다.
 * 컨테이너를 내리는 판단은 모두 그 작업의 줄(browser-daemon-client) 안에서 다시 확인한다 — 조회와 종료 사이에 다시 쓰기
 * 시작한 브라우저를 지우지 않는다.
 *
 * @module services/task-sandbox/browser-lifecycle
 */
import { BROWSER_CALL, BROWSER_DAEMON, BROWSER_LIFECYCLE } from '../../config/agent-task-browser-web';
import { getTaskSandboxConfig, type TaskSandboxConfig } from '../../config/task-sandbox';
import { getPool } from '../../data/models/unified-database';
import {
    AgentTaskBrowserRepository, STOPPED_BROWSER_INSTANCE, type BrowserSessionCheckRow, type BrowserSessionRow,
} from '../../data/repositories/agent-task-browser-repository';
import { createLogger } from '../../utils/logger';
import { AGENT_TASK_RESTART_ERROR } from '../agent-task/shutdown-drain';
import {
    listBrowserDaemons, sendBrowserDaemonCommand, stopBrowserDaemon, type BrowserDaemonContainer,
} from './browser-daemon-client';
import { getBrowserFrameHubs } from './browser-frame-hub';
import { releaseBrowser } from './browser-handover';
import { readLoginState, removeLoginState, writeLoginState } from './browser-login-state';
import { readOnlyRunningCallIds } from './browser-running-calls';
import {
    browserSlotHolders, fenceOf, holdBrowserSlot, MAX_PREPARE_ATTEMPTS, releaseBrowserSlot, setSharedBrowserHooks,
} from './browser-session-service';

const logger = createLogger('SharedBrowser');

type LifecycleRepo = Pick<AgentTaskBrowserRepository,
    'getSession' | 'returnLostControl' | 'retireIdleInstance' | 'markStopped' | 'listSessionsToCheck' | 'getTaskStates'>;
export interface LifecyclePorts {
    repo: LifecycleRepo;
    cfg: TaskSandboxConfig;
    send: typeof sendBrowserDaemonCommand;
    stop: (taskId: string, before?: (found: BrowserDaemonContainer) => Promise<boolean>) => Promise<boolean>;
    list: () => ReturnType<typeof listBrowserDaemons>;
    release: (taskId: string, epoch: number, idleMs: number) => ReturnType<typeof releaseBrowser>;
}

const defaultPorts = (): LifecyclePorts => {
    const cfg = getTaskSandboxConfig();
    return {
        repo: new AgentTaskBrowserRepository(getPool()), cfg, send: sendBrowserDaemonCommand,
        stop: (taskId, before) => stopBrowserDaemon(taskId, cfg, {}, before),
        list: () => listBrowserDaemons(cfg),
        release: (taskId, epoch, idleMs) => releaseBrowser(taskId, epoch, undefined, { idleMs }),
    };
};

// ── 로그인 상태 저장 ──
const saving = new Map<string, Promise<boolean>>();

/**
 * 에이전트 제어인 브라우저의 로그인 상태를 저장한다. 한 작업의 저장은 차례로 해, 늦게 끝난 앞 저장이 새 상태를 덮지 않게 한다.
 * 사용자가 조작하는 동안의 상태는 저장하지 않는다 — 돌려준 뒤에 저장한다. 실패해도 던지지 않는다.
 */
export function saveBrowserLoginState(taskId: string, ports: LifecyclePorts = defaultPorts()): Promise<boolean> {
    if (!ports.cfg.browserPersist) return Promise.resolve(false);
    return inSaveLine(taskId, async () => {
        const row = await ports.repo.getSession(taskId);
        if (row?.control !== 'agent' || !row.instance_id || row.instance_id === STOPPED_BROWSER_INSTANCE) return false;
        const out = await ports.send(taskId, fenceOf(row), { op: 'state' });
        if (out.kind !== 'reply' || !out.reply.ok || !out.reply.storageState) return false;
        // 그 사이 사용자가 넘겨받았거나 브라우저가 바뀌었다 — 이 상태는 돌려준 것이 아니다
        if (out.reply.instanceId !== row.instance_id || out.reply.epoch > row.epoch) return false;
        return writeLoginState(taskId, out.reply.storageState, ports.cfg);
    });
}

function inSaveLine(taskId: string, fn: () => Promise<boolean>): Promise<boolean> {
    const next = (saving.get(taskId) ?? Promise.resolve(true)).then(fn).catch((e: unknown) => {
        logger.warn(`[${taskId}] 브라우저 로그인 상태 처리 실패: ${(e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.name : 'unknown')}`);
        return false;
    });
    saving.set(taskId, next);
    void next.then(() => { if (saving.get(taskId) === next) saving.delete(taskId); });
    return next;
}

/** 작업 공간과 함께 로그인 상태를 지운다 — 진행 중인 저장이 끝난 뒤에 지워 되살아나지 않게 한다 */
export function dropBrowserLoginState(taskId: string, cfg: TaskSandboxConfig = getTaskSandboxConfig()): Promise<boolean> {
    return inSaveLine(taskId, () => removeLoginState(taskId, cfg).then(() => true));
}

// ── 종료 ──
/**
 * 이 작업의 브라우저를 내린다(완료·실패·취소·삭제·주차 만료·이어가기). 사용자가 쥐고 있던 제어권은 되돌리고, 결과를 받을 수
 * 없게 된 호출은 결과 불명으로 닫는다. 사라진 것을 확인하면 true. 던지지 않는다 — 남은 것은 주기 정리가 다시 내린다.
 */
export async function stopTaskBrowser(
    taskId: string, opts: { saveState?: boolean } = {}, given?: LifecyclePorts,
): Promise<boolean> {
    let ports: LifecyclePorts;
    try { ports = given ?? defaultPorts(); } catch (e) {
        // DB 풀이 이미 닫혔다(서버 종료 중) — 작업의 종료 정리까지 멈추지 않는다
        logger.warn(`[${taskId}] 브라우저 종료를 건너뜁니다: ${e instanceof Error ? e.message : String(e)}`);
        return false;
    }
    try {
        // 브라우저를 쓴 적이 없는 작업 — 세션 행은 컨테이너보다 먼저 만들어지므로 내릴 것이 없다
        if (!await ports.repo.getSession(taskId)) return true;
        if (opts.saveState) await saveBrowserLoginState(taskId, ports);
    } catch { /* 기록을 읽지 못해도 컨테이너는 내린다 */ }
    return closeBrowser(taskId, ports);
}

/** 지워진 작업의 브라우저와 로그인 상태를 치운다 — 세션 행이 작업과 함께 사라져 컨테이너를 바로 본다. 던지지 않는다 */
export async function discardTaskBrowser(taskId: string, ports: LifecyclePorts = defaultPorts()): Promise<void> {
    await closeBrowser(taskId, ports);
    await dropBrowserLoginState(taskId, ports.cfg);
}

async function closeBrowser(taskId: string, ports: LifecyclePorts, guard?: () => Promise<boolean>): Promise<boolean> {
    try {
        const gone = await ports.stop(taskId, async () => {
            if (guard && !await guard()) return false;
            await detachSession(taskId, ports).catch((e: unknown) => logger.warn(`[${taskId}] 브라우저 종료 기록 실패: ${e instanceof Error ? e.message : String(e)}`));
            return true;
        });
        if (gone) {
            releaseBrowserSlot(taskId);
            // 보던 실시간 화면은 다시 붙어 보지 않고 바로 끝낸다(화면은 주기 조회로 돌아가 닫힌 상태를 안내한다)
            getBrowserFrameHubs().closeTask(taskId);
        }
        return gone;
    } catch (e) {
        logger.warn(`[${taskId}] 브라우저 종료 실패(주기 정리가 다시 시도): ${e instanceof Error ? e.message : String(e)}`);
        return false;
    }
}

/** 내리기 전에 세션에서 떼어 낸다 — 이미 준비를 마친 에이전트의 호출 선점이 사라질 브라우저로 가지 않게 */
async function detachSession(taskId: string, ports: LifecyclePorts): Promise<void> {
    for (let attempt = 0; attempt < MAX_PREPARE_ATTEMPTS; attempt++) {
        const row = await ports.repo.getSession(taskId);
        if (!row) return;
        if (row.control === 'agent') return ports.repo.markStopped(taskId);
        if (await ports.repo.returnLostControl(taskId, row, row.instance_id, readOnlyRunningCallIds(taskId))) return;
    }
}

/** 쉬는 에이전트 브라우저를 로그인 상태 저장 뒤 내린다 — 그 사이 다시 쓰기 시작했으면 두고 false */
async function stopIdleBrowser(row: BrowserSessionRow, idleMs: number, ports: LifecyclePorts): Promise<boolean> {
    const { task_id: taskId, instance_id: instanceId } = row;
    if (!instanceId) return false;
    await saveBrowserLoginState(taskId, ports);
    let retired = false;
    const gone = await ports.stop(taskId, async () => {
        retired = await ports.repo.retireIdleInstance(taskId, row, instanceId, idleMs);
        return retired;
    });
    if (gone) {
        releaseBrowserSlot(taskId);
        logger.info(`[${taskId}] 쉬는 브라우저를 내렸습니다`);
    } else if (retired) logger.warn(`[${taskId}] 쉬는 브라우저를 내리지 못했습니다(다음 사용 때 새로 엽니다)`);
    return gone;
}

/** 자리가 모자랄 때 가장 오래 쉰 에이전트 브라우저 하나를 내린다 */
export async function evictIdleBrowser(
    exceptTaskId: string | undefined, holders: ReadonlyArray<{ taskId: string; lastUsedAt: number }>, ports: LifecyclePorts = defaultPorts(),
): Promise<boolean> {
    for (const { taskId } of [...holders].sort((a, b) => a.lastUsedAt - b.lastUsedAt)) {
        if (taskId === exceptTaskId) continue;
        const row = await ports.repo.getSession(taskId);
        if (row?.control !== 'agent' || row.instance_id === STOPPED_BROWSER_INSTANCE) continue;
        if (await stopIdleBrowser(row, BROWSER_LIFECYCLE.EVICT_MIN_IDLE_MS, ports)) return true;
    }
    return false;
}

// ── 주기 점검 ──
/** 세션 하나의 점검 — 사라진 브라우저의 제어권 되돌리기, 무활동 반환, 유휴 종료 */
async function checkSession(row: BrowserSessionCheckRow, running: boolean, ports: LifecyclePorts): Promise<void> {
    const { task_id: taskId, control, epoch, instance_id: instanceId, handoff_pending: handoffPending } = row;
    if (control === 'agent') {
        const limit = handoffPending ? BROWSER_LIFECYCLE.HANDOFF_IDLE_MS : BROWSER_LIFECYCLE.AGENT_IDLE_MS;
        if (row.idle_ms >= limit) await stopIdleBrowser(row, limit, ports);
        return;
    }
    if (!running) {
        // 막 여는 중일 수 있다 — 여는 줄이 끝난 뒤에도 컨테이너가 없을 때만 되돌린다
        if (row.idle_ms < BROWSER_DAEMON.READY_TIMEOUT_MS) return;
        await ports.stop(taskId, async (found) => {
            if (found.state === 'present' && found.running) return false;
            if (await ports.repo.returnLostControl(taskId, row, instanceId, readOnlyRunningCallIds(taskId))) {
                logger.info(`[${taskId}] 사라진 브라우저의 제어권을 에이전트에게 돌렸습니다(세대 ${epoch})`);
            }
            releaseBrowserSlot(taskId);
            return false;
        });
        return;
    }
    const limit = handoffPending ? BROWSER_LIFECYCLE.HANDOFF_IDLE_MS : BROWSER_LIFECYCLE.USER_IDLE_MS;
    if (row.user_idle_ms < limit) return;
    const result = await ports.release(taskId, epoch, limit);
    if (result !== 'released' && result !== 'cancelled') return;
    logger.info(`[${taskId}] 조작이 없어 브라우저를 에이전트에게 돌렸습니다(세대 ${epoch})`);
    await saveBrowserLoginState(taskId, ports);
}

/** 이 서버의 자리 기록을 실제 컨테이너에 맞춘다 — 스스로 끝난 것은 비우고, 다시 뜬 서버가 모르는 것은 적는다 */
function syncSlots(containers: ReadonlyMap<string, { running: boolean }>, rows: readonly BrowserSessionCheckRow[]): void {
    const now = Date.now();
    for (const { taskId, lastUsedAt } of browserSlotHolders()) {
        // 자리를 먼저 잡고 여는 중인 것은 아직 컨테이너가 없다
        if (!containers.get(taskId)?.running && now - lastUsedAt > 2 * BROWSER_DAEMON.READY_TIMEOUT_MS) releaseBrowserSlot(taskId);
    }
    const held = new Set(browserSlotHolders().map((h) => h.taskId));
    for (const row of rows) {
        if (containers.get(row.task_id)?.running && !held.has(row.task_id)) holdBrowserSlot(row.task_id, now - Math.max(0, row.idle_ms));
    }
}

let checking = false;
/** 1분 점검 — 던지지 않는다. 앞 점검이 아직 돌면 건너뛴다 */
export async function checkSharedBrowsers(ports: LifecyclePorts = defaultPorts()): Promise<void> {
    if (checking) return;
    checking = true;
    try {
        const containers = await ports.list();
        // docker 를 읽지 못했다 — "없다"로 보고 제어권을 빼앗지 않는다
        if (!containers) return;
        const rows = await ports.repo.listSessionsToCheck();
        syncSlots(containers, rows);
        for (const row of rows) {
            await checkSession(row, containers.get(row.task_id)?.running === true, ports)
                .catch((e: unknown) => logger.warn(`[${row.task_id}] 브라우저 점검 실패(다음 주기에 다시): ${e instanceof Error ? e.message : String(e)}`));
        }
        while (browserSlotHolders().length > BROWSER_CALL.MAX_DAEMONS && await evictIdleBrowser(undefined, browserSlotHolders(), ports));
    } catch (e) {
        logger.warn(`브라우저 점검 실패(다음 주기에 다시): ${e instanceof Error ? e.message : String(e)}`);
    } finally {
        checking = false;
    }
}

/** 끝난 작업인가 — 부팅 복구가 되살릴 작업(서버 재시작으로 잠시 failed)은 끝난 것이 아니다 */
export function isEndedTask(task: { status: string; error?: string | null }): boolean {
    if (task.status === 'completed' || task.status === 'cancelled') return true;
    return task.status === 'failed' && task.error !== AGENT_TASK_RESTART_ERROR;
}

/** 부팅·10분 정리 — 이 설치의 브라우저 컨테이너 중 끝났거나 지워진 작업의 것을 내린다. 던지지 않는다 */
export async function reapOrphanBrowsers(ports: LifecyclePorts = defaultPorts()): Promise<number> {
    let removed = 0;
    try {
        const taskIds = [...(await ports.list() ?? new Map<string, unknown>()).keys()];
        if (taskIds.length === 0) return 0;
        // 지워진 작업이거나 끝난 작업
        const ownerless = (states: Awaited<ReturnType<LifecycleRepo['getTaskStates']>>, taskId: string): boolean => {
            const task = states.get(taskId);
            return !task || isEndedTask(task);
        };
        const states = await ports.repo.getTaskStates(taskIds);
        for (const taskId of taskIds) {
            if (!ownerless(states, taskId)) continue;
            // 조회 뒤 다시 실행했을 수 있다 — 내리기 직전에 한 번 더 본다
            const gone = await closeBrowser(taskId, ports, async () => ownerless(await ports.repo.getTaskStates([taskId]), taskId));
            if (gone) removed++;
        }
    } catch (e) {
        logger.warn(`주인 없는 브라우저 정리 실패(다음 주기에 다시): ${e instanceof Error ? e.message : String(e)}`);
    }
    if (removed) logger.info(`주인 없는 브라우저 컨테이너 ${removed}개 정리`);
    return removed;
}

/** 에이전트 실행 쪽(browser-session-service)에 저장·불러오기·자리 비우기를 잇는다 */
export function connectBrowserLifecycle(): void {
    setSharedBrowserHooks({
        loadLoginState: (taskId) => readLoginState(taskId),
        afterCall: (taskId) => { void saveBrowserLoginState(taskId); },
        evictIdle: (exceptTaskId, holders) => evictIdleBrowser(exceptTaskId, holders),
        restoreSlots: () => restoreBrowserSlots(),
    });
}

/** 다시 뜬 서버의 첫 자리 배정 전 — 떠 있는 이 설치의 컨테이너를 자리로 적는다. docker 를 읽지 못하면 던진다 */
export async function restoreBrowserSlots(ports: LifecyclePorts = defaultPorts()): Promise<void> {
    const containers = await ports.list();
    if (!containers) throw new Error('브라우저 컨테이너 목록을 읽지 못했습니다');
    syncSlots(containers, await ports.repo.listSessionsToCheck());
}
// 라우트와 작업 실행이 모두 이 모듈을 불러온다 — 부팅 순서와 상관없이 첫 브라우저부터 이어지게 한다
connectBrowserLifecycle();
