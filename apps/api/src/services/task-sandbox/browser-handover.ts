/**
 * 공유 브라우저 인계(사용자 쪽) — 단위 D 의 HTTP 라우트가 부르는 함수들. 라우트 연결·요청 제한·감사·답변 처리는 D 가 한다.
 *
 * 제어권과 세대는 DB 가 기준이다. 넘겨받기를 시작할 때 세대를 올려(takeover_epoch) 그 전에 계획된 에이전트 호출이 화면을 다시
 * 보게 하고, 데몬에는 pause 로 진행 중 액션 뒤에 멈추게 한다 — 남은 액션은 데몬이 실행하지 않는다(user_takeover).
 * 라우트는 소유 번호를 올리지 않는다: 에이전트 실행이 가진 번호를 그대로 쓴다.
 *
 * @module services/task-sandbox/browser-handover
 */
import { BROWSER_CALL, BROWSER_DAEMON } from '../../config/agent-task-browser-web';
import { getPool } from '../../data/models/unified-database';
import {
    AgentTaskBrowserRepository, type BrowserSessionRow,
} from '../../data/repositories/agent-task-browser-repository';
import { createLogger } from '../../utils/logger';
import {
    ensureBrowserDaemon, sendBrowserDaemonCommand, type BrowserDaemonFence, type BrowserDaemonOutcome,
} from './browser-daemon-client';
import { readOnlyRunningCallIds } from './browser-running-calls';
import { acquireBrowserSlot, fenceOf, getSharedBrowserHooks } from './browser-session-service';

const logger = createLogger('SharedBrowser');

export type BrowserHandoverControl = 'none' | 'agent' | 'handing_over' | 'user';
/** 웹 브랜치 shared-types 의 BrowserSessionStatus 중 서버가 정하는 부분(서버 안 타입 — 공유 타입이 이 브랜치에 아직 없다) */
export interface BrowserControlView { control: BrowserHandoverControl; epoch: number; restored: boolean }

type HandoverRepo = Pick<AgentTaskBrowserRepository,
    'getSession' | 'openSession' | 'beginTakeover' | 'completeTakeover' | 'reopenTakeover' | 'recordInstance' | 'release' | 'forceTakeover'>;
export interface HandoverPorts {
    repo: HandoverRepo;
    send: (taskId: string, fence: BrowserDaemonFence, command: Parameters<typeof sendBrowserDaemonCommand>[2]) => Promise<BrowserDaemonOutcome>;
    ensure: (taskId: string, fence: BrowserDaemonFence) => Promise<{ instanceId: string }>;
}

const defaultPorts = (): HandoverPorts => ({
    repo: new AgentTaskBrowserRepository(getPool()),
    send: (taskId, fence, command) => sendBrowserDaemonCommand(taskId, fence, command),
    ensure: (taskId, fence) => ensureBrowserDaemon(taskId, fence),
});

const viewOf = (row: BrowserSessionRow | undefined): BrowserControlView => row
    ? { control: row.control, epoch: row.epoch, restored: row.restored }
    : { control: 'none', epoch: 0, restored: false };

export async function getBrowserControl(taskId: string, ports: HandoverPorts = defaultPorts()): Promise<BrowserControlView> {
    return viewOf(await ports.repo.getSession(taskId));
}

export type TakeoverOutcome = { kind: 'ok'; view: BrowserControlView } | { kind: 'ended' } | { kind: 'failed'; message: string };

/**
 * 넘겨받기(멱등) — 결과 control 이 user 면 201, handing_over 면 202(웹이 GET 으로 다시 확인하며 continueBrowserTakeover 를 부른다).
 * 세션이 없으면 새로 열고 url(없으면 last_url)로 간다. url 은 새로 열 때만 쓴다.
 */
export async function takeOverBrowser(taskId: string, opts: { url?: string } = {}, ports: HandoverPorts = defaultPorts()): Promise<TakeoverOutcome> {
    let row = await ports.repo.getSession(taskId);
    if (!row) {
        row = await ports.repo.openSession(taskId, { reason: 'takeover' }) ?? await ports.repo.getSession(taskId);
        if (!row) return { kind: 'ended' };
    }
    if (row.control === 'user') return { kind: 'ok', view: viewOf(row) };
    if (row.control === 'agent') {
        const begun = await ports.repo.beginTakeover(taskId, row);
        // 그 사이 다른 요청이 먼저 바꿨다 — 바뀐 상태로 다시 판단한다
        row = begun ?? await ports.repo.getSession(taskId);
        if (!row) return { kind: 'ended' };
        if (row.control !== 'handing_over') return { kind: 'ok', view: viewOf(row) };
    }
    return continueTakeover(taskId, row, opts.url, ports);
}

/** handing_over 를 user 로 마치려 한다(GET 확인마다) */
export async function continueBrowserTakeover(taskId: string, ports: HandoverPorts = defaultPorts()): Promise<TakeoverOutcome> {
    const row = await ports.repo.getSession(taskId);
    if (!row) return { kind: 'ok', view: viewOf(undefined) };
    if (row.control !== 'handing_over') return { kind: 'ok', view: viewOf(row) };
    return continueTakeover(taskId, row, undefined, ports);
}

async function continueTakeover(taskId: string, handing: BrowserSessionRow, url: string | undefined, ports: HandoverPorts): Promise<TakeoverOutcome> {
    let row = handing;
    // 사용자가 쓰는 브라우저도 자리를 차지한다 — 사용자 요청은 기다리지 않고 잡는다(넘치면 D 의 유휴 정리가 비운다)
    await acquireBrowserSlot(taskId, { waitMs: 0 });
    let instanceId: string;
    try {
        ({ instanceId } = await ports.ensure(taskId, fenceOf(row)));
    } catch (e) {
        return { kind: 'failed', message: e instanceof Error ? e.message : String(e) };
    }
    if (instanceId !== row.instance_id) {
        // 브라우저가 없었다(처음이거나 사라졌다) — 사라진 것이면 새로 연 세대로 인계한다(폼 입력이 사라졌음을 restored 로 알린다)
        if (row.instance_id !== null) {
            const reopened = await ports.repo.reopenTakeover(taskId, row, row.instance_id);
            if (!reopened) return { kind: 'ok', view: viewOf(await ports.repo.getSession(taskId)) };
            row = reopened;
        }
        const recorded = await ports.repo.recordInstance(taskId, row, instanceId);
        if (!recorded) return { kind: 'ok', view: viewOf(await ports.repo.getSession(taskId)) };
        row = recorded;
        const state = await getSharedBrowserHooks().loadLoginState?.(taskId).catch(() => undefined);
        const start = url ?? row.last_url ?? undefined;
        const init = await ports.send(taskId, fenceOf(row), { op: 'init', ...(state ? { storageState: state } : {}), ...(start ? { url: start } : {}) });
        if (init.kind !== 'reply' || !init.reply.ok) return { kind: 'failed', message: `init ${init.kind === 'reply' ? 'rejected' : init.kind}` };
    }
    // 진행 중 액션 뒤에 멈추게 한다 — 남은 액션은 실행하지 않는다
    const paused = await ports.send(taskId, fenceOf(row), { op: 'pause', waitMs: BROWSER_CALL.TAKEOVER_PAUSE_WAIT_MS });
    if (paused.kind !== 'reply' || !paused.reply.ok || paused.reply.idle !== true) return { kind: 'ok', view: viewOf(row) };
    const done = await ports.repo.completeTakeover(taskId, row);
    if (done) logger.info(`[${taskId}] 사용자가 공유 브라우저를 넘겨받았습니다(세대 ${done.epoch})`);
    return { kind: 'ok', view: viewOf(done ?? await ports.repo.getSession(taskId)) };
}

/** 인계 취소·돌려주기 — 'released'·'already_released' 면 질문 답변(D)을 이어 가고, 'cancelled' 는 인계 취소다 */
export async function releaseBrowser(
    taskId: string, epoch: number, ports: HandoverPorts = defaultPorts(),
): Promise<'released' | 'cancelled' | 'already_released' | 'conflict' | 'none'> {
    const row = await ports.repo.getSession(taskId);
    if (!row) return 'none';
    const fence = { epoch, owner_generation: row.owner_generation };
    const result = await ports.repo.release(taskId, fence);
    // 재시도(already_released)에도 다시 보낸다 — 앞선 resume 이 닿지 않았을 수 있고, 두 번 받아도 같다
    if (result !== 'conflict') await ports.send(taskId, fenceOf(fence), { op: 'resume' }).catch(() => undefined);
    return result;
}

/**
 * 강제 인계 — handing_over 인 그 세대에만. 페이지를 버리고 새 context 로 연다(restored). 실행 중이던 호출은 읽기 전용으로
 * 확인된 것만 failed, 나머지는 결과 불명+미해결로 닫는다(이 서버에서 결과를 기다리던 호출만 읽기 전용 여부를 안다).
 */
export async function forceBrowserTakeover(
    taskId: string, epoch: number, ports: HandoverPorts = defaultPorts(),
): Promise<{ kind: 'ok'; view: BrowserControlView } | { kind: 'conflict' } | { kind: 'failed'; message: string }> {
    const row = await ports.repo.getSession(taskId);
    if (!row || row.control !== 'handing_over' || row.epoch !== epoch) return { kind: 'conflict' };
    const state = await getSharedBrowserHooks().loadLoginState?.(taskId).catch(() => undefined);
    const reset = await ports.send(taskId, fenceOf(row), { op: 'reset', ...(state ? { storageState: state } : {}) });
    if (reset.kind !== 'reply' || !reset.reply.ok || typeof reset.reply.instanceId !== 'string') {
        return { kind: 'failed', message: `reset ${reset.kind === 'reply' ? 'rejected' : reset.kind}` };
    }
    const forced = await ports.repo.forceTakeover(taskId, row, reset.reply.instanceId, readOnlyRunningCallIds(taskId));
    if (!forced) return { kind: 'conflict' };
    // reset 은 일시 정지를 풀지 않는다 — 사용자 입력을 받으려면 멈춘 상태여야 한다
    await ports.send(taskId, fenceOf(forced), { op: 'pause', waitMs: 0 });
    logger.info(`[${taskId}] 공유 브라우저를 강제로 넘겨받았습니다(세대 ${forced.epoch})`);
    return { kind: 'ok', view: viewOf(forced) };
}

/** 넘겨받은 사용자 입력 — 정해진 시간 안에 반드시 답한다(넘으면 ok:false). 세대가 다르거나 사용자 제어가 아니면 conflict(409) */
export async function sendBrowserInput(
    taskId: string, epoch: number, input: Record<string, unknown>, ports: HandoverPorts = defaultPorts(),
): Promise<{ kind: 'conflict' } | { kind: 'reply'; ok: boolean; body: Record<string, unknown> }> {
    const row = await ports.repo.getSession(taskId);
    if (!row || row.control !== 'user' || row.epoch !== epoch) return { kind: 'conflict' };
    const limit = BROWSER_DAEMON.INPUT_TIMEOUT_MS + BROWSER_CALL.INPUT_REPLY_MARGIN_MS;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), limit); });
    try {
        const out = await Promise.race([ports.send(taskId, fenceOf(row), { op: 'input', input }), late]);
        if (!out || out.kind !== 'reply') return { kind: 'reply', ok: false, body: { error: out ? out.kind : 'timeout' } };
        return { kind: 'reply', ok: out.reply.ok === true, body: out.reply as Record<string, unknown> };
    } finally {
        if (timer) clearTimeout(timer);
    }
}
