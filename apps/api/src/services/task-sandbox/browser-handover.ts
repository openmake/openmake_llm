/**
 * 공유 브라우저 인계(사용자 쪽) — 넘겨받기 라우트(routes/agent-task-browser-session)와 수명 점검이 부르는 함수들.
 *
 * 제어권과 세대는 DB 가 기준이다. 넘겨받기를 시작할 때 세대를 올려(takeover_epoch) 그 전에 계획된 에이전트 호출이 화면을 다시
 * 보게 하고, 데몬에는 pause 로 진행 중 액션 뒤에 멈추게 한다 — 남은 액션은 데몬이 실행하지 않는다(user_takeover).
 * 라우트는 소유 번호를 올리지 않는다: 에이전트 실행이 가진 번호를 그대로 쓴다.
 *
 * @module services/task-sandbox/browser-handover
 */
import type { BrowserSessionStatus } from '@openmake/shared-types';
import { BROWSER_CALL, BROWSER_DAEMON } from '../../config/agent-task-browser-web';
import { getPool } from '../../data/models/unified-database';
import {
    AgentTaskBrowserRepository, type BrowserSessionRow,
} from '../../data/repositories/agent-task-browser-repository';
import { createLogger } from '../../utils/logger';
import {
    ensureBrowserDaemon, sendBrowserDaemonCommand, type BrowserDaemonFence, type BrowserDaemonIdentity, type BrowserDaemonOutcome,
} from './browser-daemon-client';
import { AGENT_TASK_RESTART_ERROR } from '../agent-task/shutdown-drain';
import { readOnlyRunningCallIds } from './browser-running-calls';
import { acquireBrowserSlot, fenceOf, getSharedBrowserHooks, holdBrowserSlot, initBrowserDaemon, MAX_PREPARE_ATTEMPTS } from './browser-session-service';

const logger = createLogger('SharedBrowser');

/** 화면에 주는 상태 중 세션이 정하는 부분 */
export type BrowserControlView = Pick<BrowserSessionStatus, 'control' | 'epoch' | 'restored'>;

type HandoverRepo = Pick<AgentTaskBrowserRepository,
    'getSession' | 'openSession' | 'beginTakeover' | 'completeTakeover' | 'reopenTakeover' | 'recordInstance' | 'release' | 'forceTakeover' | 'touchUserInput'>;
export interface HandoverPorts {
    repo: HandoverRepo;
    send: (taskId: string, fence: BrowserDaemonFence, command: Parameters<typeof sendBrowserDaemonCommand>[2]) => Promise<BrowserDaemonOutcome>;
    ensure: (taskId: string, fence: BrowserDaemonFence) => Promise<BrowserDaemonIdentity>;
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

/**
 * taken — 이 호출이 넘겨받기를 마쳤다(handing_over → user 전이를 DB 에서 직접 일으켰다). 같은 세대에서 한 번만 true 라
 * 호출부가 "넘겨받기 완료" 감사를 남기는 기준이다(관리자 지표가 센다). 이미 user 였거나 아직 넘겨받는 중이면 없다.
 */
export type TakeoverOutcome = { kind: 'ok'; view: BrowserControlView; taken?: true } | { kind: 'ended' } | { kind: 'failed'; message: string };

/**
 * 넘겨받기(멱등) — 결과 control 이 user 면 201, handing_over 면 202(웹이 GET 으로 다시 확인하며 continueBrowserTakeover 를 부른다).
 * 세션이 없으면 새로 열고 url(없으면 last_url)로 간다. url 은 새로 열 때만 쓴다.
 */
export async function takeOverBrowser(taskId: string, opts: { url?: string } = {}, ports: HandoverPorts = defaultPorts()): Promise<TakeoverOutcome> {
    for (let attempt = 0; attempt < MAX_PREPARE_ATTEMPTS; attempt++) {
        const row = await ports.repo.getSession(taskId)
            ?? await ports.repo.openSession(taskId, { reason: 'takeover' })
            ?? await ports.repo.getSession(taskId);
        if (!row) return { kind: 'ended' };
        // 그 사이 다른 요청이나 에이전트의 소유 번호가 먼저 바꿨으면(undefined) 다시 읽어 판단한다
        const handing = row.control === 'agent' ? await ports.repo.beginTakeover(taskId, row) : row;
        if (handing) return continueTakeover(taskId, handing, opts.url, ports);
    }
    return { kind: 'failed', message: '브라우저 상태가 거듭 바뀌었습니다' };
}

/** handing_over 를 user 로 마치려 한다(GET 확인마다) */
export async function continueBrowserTakeover(taskId: string, ports: HandoverPorts = defaultPorts()): Promise<TakeoverOutcome> {
    const row = await ports.repo.getSession(taskId);
    if (row?.control !== 'handing_over') return { kind: 'ok', view: viewOf(row) };
    return continueTakeover(taskId, row, undefined, ports);
}

async function continueTakeover(taskId: string, handing: BrowserSessionRow, url: string | undefined, ports: HandoverPorts): Promise<TakeoverOutcome> {
    // 사용자가 쓰는 브라우저도 자리를 차지한다 — 사용자 요청은 기다리지 않고 잡는다(넘친 만큼은 점검이 쉬는 것부터 내린다)
    if (!await acquireBrowserSlot(taskId, { waitMs: 0 })) holdBrowserSlot(taskId);
    let row: BrowserSessionRow | undefined = handing;
    for (let attempt = 0; attempt < MAX_PREPARE_ATTEMPTS; attempt++) {
        const outcome = await stepTakeover(taskId, row, url, ports);
        if (outcome !== 'conflict') return outcome;
        row = await ports.repo.getSession(taskId);
        if (!row || row.control === 'agent') break;
    }
    return { kind: 'ok', view: viewOf(row) };
}

/** 'conflict' — 소유 번호나 세대가 그 사이 바뀌었다. 다시 읽어 잇는다 */
async function stepTakeover(taskId: string, current: BrowserSessionRow, url: string | undefined, ports: HandoverPorts): Promise<TakeoverOutcome | 'conflict'> {
    let row = current;
    let daemon: Awaited<ReturnType<HandoverPorts['ensure']>>;
    try {
        daemon = await ports.ensure(taskId, fenceOf(row));
    } catch (e) {
        const now = await ports.repo.getSession(taskId);
        if (now && (now.owner_generation !== row.owner_generation || now.epoch !== row.epoch)) return 'conflict';
        return { kind: 'failed', message: e instanceof Error ? e.message : String(e) };
    }
    if (daemon.instanceId !== row.instance_id) {
        // 브라우저가 없었다(처음이거나 사라졌다) — 사라진 것이면 새로 연 세대로 인계한다(폼 입력이 사라졌음을 restored 로 알린다)
        if (row.instance_id !== null) {
            const reopened = await ports.repo.reopenTakeover(taskId, row, row.instance_id);
            if (!reopened) return 'conflict';
            row = reopened;
        }
        const recorded = await ports.repo.recordInstance(taskId, row, daemon.instanceId);
        if (!recorded) return 'conflict';
        row = recorded;
    }
    if (!daemon.initialized) {
        const init = await initBrowserDaemon(ports.send, row, url);
        if (init === 'conflict') return 'conflict';
        if (init !== 'ok') return { kind: 'failed', message: init.message };
    }
    // 이미 사용자 제어다 — 살아 있는 데몬인 것을 확인했으니 그대로 둔다
    if (row.control === 'user' && daemon.paused) return { kind: 'ok', view: viewOf(row) };
    // 진행 중 액션 뒤에 멈추게 한다 — 남은 액션은 실행하지 않는다
    const paused = await ports.send(taskId, fenceOf(row), { op: 'pause', waitMs: BROWSER_CALL.TAKEOVER_PAUSE_WAIT_MS });
    if (paused.kind === 'reply' && paused.reply.ok && paused.reply.idle === true) {
        const done = await ports.repo.completeTakeover(taskId, row);
        if (done) {
            logger.info(`[${taskId}] 사용자가 공유 브라우저를 넘겨받았습니다(세대 ${done.epoch})`);
            return { kind: 'ok', view: viewOf(done), taken: true };
        }
    }
    const now = await ports.repo.getSession(taskId);
    // 그 사이 인계를 취소했다 — 취소의 resume 보다 늦게 닿은 pause 를 푼다(새 인계가 시작됐으면 세대가 낮아 거절된다)
    if (now?.control === 'agent') await ports.send(taskId, fenceOf(now), { op: 'resume' });
    return { kind: 'ok', view: viewOf(now) };
}

/**
 * 인계 취소·돌려주기 — 'released'·'already_released' 면 호출부가 질문 답변을 이어 가고, 'cancelled' 는 인계 취소다.
 * idleMs 는 무활동 반환(점검)에서만 준다 — 그 사이 다시 조작했으면 'conflict'.
 * userRequest 는 사용자의 돌려주기·인계 취소 — 끝난 작업에서는 이미 돌려준 세대의 재시도만 받는다('task_ended').
 */
export async function releaseBrowser(
    taskId: string, epoch: number, ports: HandoverPorts = defaultPorts(), opts: { idleMs?: number; userRequest?: boolean } = {},
): Promise<'released' | 'cancelled' | 'already_released' | 'conflict' | 'task_ended' | 'none'> {
    const repoOpts = {
        ...(opts.idleMs === undefined ? {} : { idleMs: opts.idleMs }),
        ...(opts.userRequest ? { refuseEnded: { restartError: AGENT_TASK_RESTART_ERROR } } : {}),
    };
    for (let attempt = 0; attempt < MAX_PREPARE_ATTEMPTS; attempt++) {
        const row = await ports.repo.getSession(taskId);
        if (!row) return 'none';
        const fence = { epoch, owner_generation: row.owner_generation };
        const result = await ports.repo.release(taskId, fence, repoOpts);
        if (result === 'task_ended') return result;
        if (result !== 'conflict') {
            // 이미 새 인계가 시작됐다면 이전 반환의 답변만 처리한다.
            if (result === 'already_released' && row.epoch !== epoch) return result;
            // 같은 세대의 재시도(already_released)에도 다시 보낸다 — 앞선 resume 이 닿지 않았을 수 있고, 두 번 받아도 같다
            await ports.send(taskId, fenceOf(fence), { op: 'resume' }).catch(() => undefined);
            return result;
        }
        // 읽은 뒤 에이전트 실행이 소유 번호만 올렸으면 사용자의 세대는 그대로다 — 다시 읽어 돌려준다
        if ((await ports.repo.getSession(taskId))?.owner_generation === row.owner_generation) break;
    }
    return 'conflict';
}

/**
 * 강제 인계 — handing_over 인 그 세대에만. 페이지를 버리고 새 context 로 연다(restored). 실행 중이던 호출은 읽기 전용으로
 * 확인된 것만 failed, 나머지는 결과 불명+미해결로 닫는다(이 서버에서 결과를 기다리던 호출만 읽기 전용 여부를 안다).
 */
export async function forceBrowserTakeover(
    taskId: string, epoch: number, ports: HandoverPorts = defaultPorts(),
): Promise<{ kind: 'ok'; view: BrowserControlView; taken: true } | { kind: 'conflict' } | { kind: 'failed'; message: string }> {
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
    return { kind: 'ok', view: viewOf(forced), taken: true };
}

/** 넘겨받은 사용자 입력 — 정해진 시간 안에 반드시 답한다(넘으면 ok:false). 세대가 다르거나 사용자 제어가 아니면 conflict(409) */
export async function sendBrowserInput(
    taskId: string, epoch: number, input: Record<string, unknown>, ports: HandoverPorts = defaultPorts(),
): Promise<{ kind: 'conflict' } | { kind: 'reply'; ok: boolean; body: Record<string, unknown> }> {
    const limit = BROWSER_DAEMON.INPUT_TIMEOUT_MS + BROWSER_CALL.INPUT_REPLY_MARGIN_MS;
    let expired = false;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => { expired = true; resolve(null); }, limit);
    });
    try {
        const out = await Promise.race([sendInput(), late]);
        if (out === 'conflict') return { kind: 'conflict' };
        if (!out || out.kind !== 'reply') return { kind: 'reply', ok: false, body: { error: out ? out.kind : 'timeout' } };
        return { kind: 'reply', ok: out.reply.ok === true, body: out.reply as Record<string, unknown> };
    } finally {
        if (timer) clearTimeout(timer);
    }

    async function sendInput(): Promise<BrowserDaemonOutcome | 'conflict' | null> {
        // 무활동 반환을 막는 DB 갱신도 응답 상한에 포함한다.
        const row = await ports.repo.touchUserInput(taskId, epoch);
        if (!row) return 'conflict';
        if (expired) return null;
        const fence = fenceOf(row);
        const first = await ports.send(taskId, fence, { op: 'input', input });
        if (expired || first.kind !== 'reply' || first.reply.error !== 'not_paused') return first;

        // 강제 인계의 pause 누락만 복구한다. 응답을 기다리던 중 사용자가 이미 돌려줬을 수도 있다.
        const stillHeld = (now?: BrowserSessionRow) => now?.control === 'user'
            && now.epoch === epoch && now.owner_generation === row.owner_generation;
        if (!stillHeld(await ports.repo.getSession(taskId))) return 'conflict';
        if (expired) return null;
        const paused = await ports.send(taskId, fence, { op: 'pause', waitMs: 0 });
        const now = await ports.repo.getSession(taskId);
        if (!stillHeld(now)) {
            // 반환의 resume보다 늦게 닿은 pause를 푼다. 새 인계 세대는 건드리지 않는다.
            if (now?.control === 'agent' && now.epoch === epoch) await ports.send(taskId, fenceOf(now), { op: 'resume' });
            return 'conflict';
        }
        if (expired) return null;
        if (paused.kind !== 'reply' || !paused.reply.ok) return paused;
        return ports.send(taskId, fence, { op: 'input', input });
    }
}

/** 넘겨받은 사용자가 볼 화면 — 사용자 제어가 아니면 화면을 주지 않는다 */
export async function getBrowserScreenshot(
    taskId: string, ports: HandoverPorts = defaultPorts(),
): Promise<{ view: BrowserControlView; image: string | null; url: string; title: string }> {
    const row = await ports.repo.getSession(taskId);
    const view = viewOf(row);
    if (row?.control !== 'user') return { view, image: null, url: '', title: '' };
    const out = await ports.send(taskId, fenceOf(row), { op: 'shot' });
    // 페이지 이동 중에는 찍지 못할 수 있다 — 다음 확인에서 다시 받는다
    if (out.kind !== 'reply' || !out.reply.ok || typeof out.reply.image !== 'string') return { view, image: null, url: '', title: '' };
    return { view, image: out.reply.image, url: String(out.reply.url ?? ''), title: String(out.reply.title ?? '') };
}
