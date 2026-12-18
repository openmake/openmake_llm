/**
 * 공유 브라우저 실시간 화면 허브 — 작업마다 데몬의 화면 흐름(POST /stream)을 `docker exec … curl -N` 하나로 받아
 * 구독자(SSE 창)에게 나눠 준다. 보는 창이 여럿이어도 exec 는 하나다.
 *
 * - 데몬은 첫 줄에 hello 를 보낸다. hello 없이 끝나면 옛 데몬(실시간 화면 없음)이거나 아직 뜨지 않은 것이다 — 옛 데몬이면
 *   'unsupported' 로 모두 끝내 화면이 종전 주기 조회로 돌아가게 하고, 그 판정을 잠시 기억한다(다시 exec 하지 않게).
 * - 흐름이 끊기면 구독자가 남아 있는 동안 다시 붙는다. hello 를 못 받고 연달아 끊기면 'unavailable' 로 끝낸다.
 * - 제어권·세대는 작업마다 한 번씩(SESSION_RECHECK_MS) 읽어 구독자에게 알린다 — 어떤 화면을 누구에게 보낼지는
 *   frameVisibleTo 가 프레임의 꼬리표(데몬이 찍은 세대·사용자 제어 여부)와 이 값으로 정한다.
 *   새로 붙은 창에는 읽어 둔 값이 아니라 붙은 뒤에 새로 읽은 값을 준다 — 읽어 둔 값은 넘겨받는 중의 handing_over 일 수 있다.
 * - 데몬의 주기 신호(ping)는 구독자에게 ping 으로 넘긴다 — 화면이 그대로면 프레임이 오지 않으므로, 흐름이 살아 있다는 근거가 된다.
 * - 마지막 구독이 끝나면 IDLE_GRACE_MS 뒤 exec 를 끝내고 컨테이너 안에 남은 curl 도 꼬리표로 정리한다.
 * 어떤 실패도 던지지 않는다 — 화면 흐름이 브라우저 조작을 막지 않는다.
 *
 * @module services/task-sandbox/browser-frame-hub
 */
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { BROWSER_STREAM, LIVE_VIEW } from '../../config/agent-task-live-view';
import { getTaskSandboxConfig } from '../../config/task-sandbox';
import { getPool } from '../../data/models/unified-database';
import { AgentTaskBrowserRepository } from '../../data/repositories/agent-task-browser-repository';
import type { BrowserSessionControl } from '../../utils/browser-call-rules';
import { createLogger } from '../../utils/logger';
import { browserDaemonContainerName, buildBrowserStreamBody, buildBrowserStreamExecArgs } from './browser-daemon-args';
import { buildKillExecArgs, runProcess } from './sandbox-docker-cli';

const logger = createLogger('BrowserFrameHub');

/** 주소·제목 길이 상한 — 조회 화면(live-browser-frame)과 같다 */
const URL_MAX_CHARS = 2000;
const TITLE_MAX_CHARS = 300;
/** 한 줄의 상한(자) — 프레임 상한(byte)의 base64 + 여유. 넘는 줄은 통째로 버린다 */
const LINE_MAX_CHARS = Math.ceil(LIVE_VIEW.FRAME_MAX_BYTES * 4 / 3) + 64 * 1024;
/** 옛 데몬 판정을 기억하는 시간(ms) — 그동안 같은 작업은 exec 하지 않고 바로 'unsupported' */
const UNSUPPORTED_TTL_MS = 5 * 60_000;
/** 이보다 짧게 살다 끝난 흐름은 실패로 센다(hello 를 받았어도) — 바로 끊기는 데몬에 exec 를 되풀이하지 않게 */
const SHORT_LIVED_MS = 5000;
/** exec 의 curl 상한 — 흐름 최대 길이보다 길게(그 전에 창이 먼저 끝난다) */
const EXEC_MAX_TIME_SEC = Math.ceil(BROWSER_STREAM.MAX_DURATION_MS / 1000) + 60;

export interface BrowserStreamFrame { image: string; url: string; title: string; epoch: number; paused: boolean; at: number }
export interface BrowserStreamSession { control: BrowserSessionControl; epoch: number }
export type BrowserStreamEndReason = 'unsupported' | 'unavailable';
export type BrowserHubEvent =
    | { type: 'frame'; frame: BrowserStreamFrame }
    | { type: 'session'; session: BrowserStreamSession | null }
    /** 데몬이 살아 있다(주기 신호) */
    | { type: 'ping' }
    | { type: 'end'; reason: BrowserStreamEndReason };
export type BrowserStreamView = 'takeover' | 'live';

/** PURE: 이 프레임을 그 화면에 보여도 되나 — 넘겨받은 화면은 사용자 제어 중 같은 세대만, 실시간 작업 화면은 에이전트 제어 중만 */
export function frameVisibleTo(view: BrowserStreamView, frame: BrowserStreamFrame, session: BrowserStreamSession | null): boolean {
    if (!session) return false;
    if (view === 'takeover') return session.control === 'user' && frame.paused && frame.epoch === session.epoch;
    return session.control === 'agent' && !frame.paused && frame.epoch <= session.epoch;
}

/** 데몬 흐름 하나 — 시험에서는 가짜로 바꾼다 */
export interface StreamProcess {
    onData(fn: (chunk: string) => void): void;
    onClose(fn: () => void): void;
    kill(): void;
}

export interface FrameHubPorts {
    spawnStream: (taskId: string, execId: string) => StreamProcess;
    /** CLI 를 죽인 뒤 컨테이너 안에 남은 curl 을 정리한다 */
    killStream: (taskId: string, execId: string) => Promise<void>;
    getSession: (taskId: string) => Promise<BrowserStreamSession | null>;
    now: () => number;
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (t: unknown) => void;
}

function defaultPorts(): FrameHubPorts {
    const repo = new AgentTaskBrowserRepository(getPool());
    return {
        spawnStream: (taskId, execId) => {
            const cfg = getTaskSandboxConfig();
            const child = spawn(cfg.dockerPath, buildBrowserStreamExecArgs(browserDaemonContainerName(taskId), execId, EXEC_MAX_TIME_SEC), {
                stdio: ['pipe', 'pipe', 'ignore'],
            });
            child.stdin.on('error', () => { /* 이미 끝난 exec */ });
            child.stdin.end(buildBrowserStreamBody());
            child.stdout.setEncoding('utf8');
            return {
                onData: (fn) => { child.stdout.on('data', fn); },
                onClose: (fn) => { child.on('close', fn); child.on('error', fn); },
                kill: () => { child.kill('SIGKILL'); },
            };
        },
        killStream: async (taskId, execId) => {
            const cfg = getTaskSandboxConfig();
            await runProcess(cfg.dockerPath, buildKillExecArgs(browserDaemonContainerName(taskId), execId), { timeoutMs: 10_000, outputCap: 4096 });
        },
        getSession: async (taskId) => {
            const row = await repo.getSession(taskId);
            return row ? { control: row.control, epoch: row.epoch } : null;
        },
        now: Date.now,
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    };
}

/** PURE: 데몬이 보낸 프레임 줄을 검사해 상한 안의 값으로 고친다 — 형식이 틀리면 null */
export function toStreamFrame(raw: Record<string, unknown>): BrowserStreamFrame | null {
    const { image, url, title, epoch, paused, at } = raw;
    if (typeof image !== 'string' || image.length === 0 || !Number.isSafeInteger(epoch) || typeof paused !== 'boolean') return null;
    if (Buffer.byteLength(image, 'base64') > LIVE_VIEW.FRAME_MAX_BYTES) return null;
    return {
        image, epoch: epoch as number, paused,
        url: String(url ?? '').slice(0, URL_MAX_CHARS),
        title: String(title ?? '').slice(0, TITLE_MAX_CHARS),
        at: typeof at === 'number' && Number.isFinite(at) ? at : Date.now(),
    };
}

type Listener = (ev: BrowserHubEvent) => void;

/**
 * 창 하나의 제어 상태 수신 — freshFrom 은 이 창이 받을 첫 제어 상태의 최소 읽기 순번이다(붙은 뒤에 시작한 읽기).
 * 그 전까지는 제어 상태를 보내지 않는다 — 읽어 둔 값은 SESSION_RECHECK_MS 만큼 낡았을 수 있다(넘겨받는 중에 읽은 handing_over 로
 * 막 넘겨받은 창을 control 로 끝냈다). null 이면 이미 받았고, 그 뒤로는 바뀔 때만 받는다.
 */
interface ListenerState { freshFrom: number | null }

class TaskFrameHub {
    private readonly listeners = new Map<Listener, ListenerState>();
    private child: StreamProcess | null = null;
    private execId: string | null = null;
    private startedAt = 0;
    private hello = false;
    private rejected: 'old' | 'busy' | null = null;
    private failures = 0;
    private buf = '';
    private skipping = false;
    private latest: BrowserStreamFrame | null = null;
    private session: BrowserStreamSession | null = null;
    private sessionKnown = false;
    /** 시작한 읽기의 순번과, 반영한 가장 늦은 읽기의 순번 — 늦게 끝난 앞선 읽기가 뒤의 값을 덮지 않게 */
    private readSeq = 0;
    private appliedSeq = 0;
    private sessionTimer: unknown = null;
    private restartTimer: unknown = null;
    private idleTimer: unknown = null;
    private closed = false;

    constructor(
        private readonly taskId: string,
        private readonly ports: FrameHubPorts,
        private readonly onDone: (reason: BrowserStreamEndReason | null) => void,
    ) {}

    get size(): number { return this.listeners.size; }

    subscribe(fn: Listener): () => void {
        if (this.idleTimer !== null) { this.ports.clearTimeout(this.idleTimer); this.idleTimer = null; }
        // 제어 상태는 붙은 뒤에 새로 읽은 값으로 준다(아래 읽기가 그 순번이다). 화면은 바로 준다 — 받는 쪽이 제어 상태를 알 때까지 쥐고 있다
        this.listeners.set(fn, { freshFrom: this.readSeq + 1 });
        if (this.latest) fn({ type: 'frame', frame: this.latest });
        if (!this.child && this.restartTimer === null) this.start();
        if (this.sessionTimer === null) void this.pollSession();
        else void this.readSession();
        return () => {
            if (!this.listeners.delete(fn) || this.listeners.size > 0 || this.closed) return;
            this.idleTimer = this.ports.setTimeout(() => { this.idleTimer = null; this.close(null); }, BROWSER_STREAM.IDLE_GRACE_MS);
        };
    }

    private emit(ev: BrowserHubEvent): void {
        for (const fn of [...this.listeners.keys()]) this.deliver(fn, ev);
    }

    private deliver(fn: Listener, ev: BrowserHubEvent): void {
        try { fn(ev); } catch (err) { logger.debug(`[${this.taskId}] 화면 구독자 오류: ${(err as Error).message}`); }
    }

    /**
     * 제어 상태를 한 번 읽어 반영한다. 앞서 시작한 읽기가 늦게 끝나면 버린다. 바뀌었으면 받은 창들에게 알리고,
     * 붙은 뒤의 첫 값을 기다리던 창에게는 바뀌지 않았어도 준다. 읽지 못하면 앞 값을 둔다 — 기다리던 창은 다음 확인에서 받는다.
     */
    private async readSession(): Promise<void> {
        const seq = ++this.readSeq;
        let next: BrowserStreamSession | null;
        try {
            next = await this.ports.getSession(this.taskId);
        } catch {
            return;
        }
        if (this.closed || seq <= this.appliedSeq) return;
        this.appliedSeq = seq;
        const changed = !this.sessionKnown || next?.control !== this.session?.control || next?.epoch !== this.session?.epoch;
        this.session = next;
        this.sessionKnown = true;
        for (const [fn, state] of [...this.listeners]) {
            if (state.freshFrom !== null) {
                if (seq < state.freshFrom) continue;
                state.freshFrom = null;
            } else if (!changed) continue;
            // 앞 창의 처리 중에 빠진 창에는 보내지 않는다
            if (this.listeners.get(fn) === state) this.deliver(fn, { type: 'session', session: next });
        }
    }

    private async pollSession(): Promise<void> {
        this.sessionTimer = 'pending';
        await this.readSession();
        if (this.closed) { this.sessionTimer = null; return; }
        this.sessionTimer = this.ports.setTimeout(() => { void this.pollSession(); }, BROWSER_STREAM.SESSION_RECHECK_MS);
    }

    private start(): void {
        this.restartTimer = null;
        if (this.closed) return;
        const execId = randomUUID();
        this.execId = execId;
        this.hello = false;
        this.rejected = null;
        this.buf = '';
        this.skipping = false;
        this.startedAt = this.ports.now();
        let child: StreamProcess;
        try {
            child = this.ports.spawnStream(this.taskId, execId);
        } catch (err) {
            logger.warn(`[${this.taskId}] 화면 흐름 exec 실패: ${(err as Error).message}`);
            this.onExit(execId);
            return;
        }
        this.child = child;
        child.onData((chunk) => { if (this.execId === execId) this.feed(chunk); });
        let exited = false;
        child.onClose(() => { if (exited) return; exited = true; this.onExit(execId); });
    }

    /** 줄 단위로 끊어 읽는다 — 상한을 넘는 줄은 다음 줄바꿈까지 버린다 */
    private feed(chunk: string): void {
        let rest = chunk;
        for (;;) {
            const nl = rest.indexOf('\n');
            if (nl < 0) {
                if (this.skipping) return;
                this.buf += rest;
                if (this.buf.length > LINE_MAX_CHARS) { this.buf = ''; this.skipping = true; }
                return;
            }
            const line = this.skipping ? '' : this.buf + rest.slice(0, nl);
            this.buf = '';
            this.skipping = false;
            rest = rest.slice(nl + 1);
            if (line.length > LINE_MAX_CHARS) continue;
            if (line.trim()) this.handleLine(line);
        }
    }

    private handleLine(line: string): void {
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(line) as Record<string, unknown>; } catch { return; }
        if (!this.hello) {
            if (msg.type === 'hello') { this.hello = true; return; }
            // /stream 이 없는 옛 데몬(not_found)·규약이 다른 데몬(protocol)·흐름 상한(too_many_streams)
            this.rejected = msg.error === 'too_many_streams' ? 'busy' : 'old';
            return;
        }
        // 데몬의 주기 신호 — 창들이 흐름이 살아 있다는 근거로 쓴다(화면이 그대로면 프레임이 오지 않는다)
        if (msg.type === 'ping') { this.emit({ type: 'ping' }); return; }
        if (msg.type !== 'frame') return;
        const parsed = toStreamFrame(msg);
        if (!parsed) return;
        // 시각은 이 서버의 시계로 다시 찍는다(조회 화면의 at 과 같은 기준, 늘 커지게) — 화면이 경과 시간을 이 값으로 센다
        const frame = { ...parsed, at: Math.max(this.ports.now(), (this.latest?.at ?? 0) + 1) };
        this.latest = frame;
        this.failures = 0;
        this.emit({ type: 'frame', frame });
    }

    private onExit(execId: string): void {
        if (this.execId !== execId) return;
        this.child = null;
        this.execId = null;
        void this.ports.killStream(this.taskId, execId).catch(() => { /* 정리 실패 — curl 의 --max-time 이 끝낸다 */ });
        if (this.closed || this.listeners.size === 0) return;
        if (this.rejected === 'old') { this.close('unsupported'); return; }
        const shortLived = this.ports.now() - this.startedAt < SHORT_LIVED_MS;
        if (!this.hello || shortLived) this.failures += 1;
        if (this.failures >= BROWSER_STREAM.MAX_RESTART_FAILURES) { this.close('unavailable'); return; }
        this.restartTimer = this.ports.setTimeout(() => this.start(), BROWSER_STREAM.RESTART_DELAY_MS);
    }

    close(reason: BrowserStreamEndReason | null): void {
        if (this.closed) return;
        this.closed = true;
        if (reason) this.emit({ type: 'end', reason });
        this.listeners.clear();
        for (const t of [this.restartTimer, this.idleTimer, this.sessionTimer]) {
            if (t !== null && t !== 'pending') this.ports.clearTimeout(t);
        }
        this.restartTimer = this.idleTimer = this.sessionTimer = null;
        const { child, execId } = this;
        this.child = null;
        this.execId = null;
        if (child) {
            try { child.kill(); } catch { /* 이미 끝남 */ }
            if (execId) void this.ports.killStream(this.taskId, execId).catch(() => {});
        }
        this.onDone(reason);
    }
}

export type SubscribeResult = { kind: 'ok'; unsubscribe: () => void } | { kind: 'unsupported' } | { kind: 'busy' };

/** 작업별 허브 모음 — 서버에 하나 */
export class BrowserFrameHubs {
    private readonly hubs = new Map<string, TaskFrameHub>();
    private readonly unsupportedUntil = new Map<string, number>();

    constructor(private readonly portsFactory: () => FrameHubPorts = defaultPorts) {}

    private portsCache: FrameHubPorts | null = null;
    private get ports(): FrameHubPorts { return (this.portsCache ??= this.portsFactory()); }

    subscribe(taskId: string, fn: Listener): SubscribeResult {
        const until = this.unsupportedUntil.get(taskId);
        if (until !== undefined) {
            if (this.ports.now() < until) return { kind: 'unsupported' };
            this.unsupportedUntil.delete(taskId);
        }
        let hub = this.hubs.get(taskId);
        if (!hub) {
            if (this.hubs.size >= BROWSER_STREAM.MAX_TASKS) return { kind: 'busy' };
            const created: TaskFrameHub = new TaskFrameHub(taskId, this.ports, (reason) => {
                if (this.hubs.get(taskId) === created) this.hubs.delete(taskId);
                if (reason === 'unsupported') this.unsupportedUntil.set(taskId, this.ports.now() + UNSUPPORTED_TTL_MS);
            });
            hub = created;
            this.hubs.set(taskId, hub);
        }
        return { kind: 'ok', unsubscribe: hub.subscribe(fn) };
    }

    /** 브라우저가 정리됐다 — 그 작업의 흐름을 끝낸다(보는 창은 'unavailable' 로 주기 조회로 돌아간다) */
    closeTask(taskId: string): void {
        this.hubs.get(taskId)?.close('unavailable');
        this.unsupportedUntil.delete(taskId);
    }

    /** 서버 종료 — 모든 exec 를 끝낸다 */
    closeAll(): void {
        for (const hub of [...this.hubs.values()]) hub.close('unavailable');
    }

    get activeTasks(): number { return this.hubs.size; }
}

let shared: BrowserFrameHubs | null = null;
export function getBrowserFrameHubs(): BrowserFrameHubs {
    return (shared ??= new BrowserFrameHubs());
}
