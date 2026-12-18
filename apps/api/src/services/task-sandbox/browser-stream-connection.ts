/**
 * 공유 브라우저 실시간 화면 — SSE 연결 하나. 허브(browser-frame-hub)의 프레임·제어권을 받아 이 창에 보일 것만 보낸다.
 *
 * 이벤트: state {control, epoch} · frame {image, url, title, epoch, at} · end {reason}. end 뒤에는 연결을 닫는다.
 *   state 는 제어 상태를 알게 되거나 바뀔 때, 그리고 데몬의 주기 신호(허브의 ping)마다 같은 값으로 다시 온다 — 화면은 바뀔 때만
 *   프레임이 오므로, 받는 쪽은 이것으로 흐름이 살아 있는지 안다(멈춘 화면을 낡았다고 하지 않는다). 막혀 있으면 다시 보내지 않는다.
 *   end 이유: control(제어권·세대가 이 화면과 달라짐) · expired(흐름 최대 길이·토큰 만료 — 다시 열면 된다) ·
 *   revoked(인증 철회·로그아웃) · unsupported(실시간 화면이 없는 데몬·꺼짐) · unavailable(데몬에 붙지 못함) · busy(한도)
 * - 받는 쪽이 느리면(write 가 false) drain 까지 가장 최근 프레임 하나만 남긴다. 프레임 아닌 줄이 상한을 넘으면 끊는다.
 * - 인증: 토큰 만료 시각에 끊고, 인증 철회 이벤트에 끊고, AUTH_RECHECK_MS 마다 토큰(폐기 여부 포함)을 다시 확인한다.
 * - 한 사용자·서버 전체의 동시 연결을 센다(tryReserveStream).
 *
 * @module services/task-sandbox/browser-stream-connection
 */
import { BROWSER_STREAM } from '../../config/agent-task-live-view';
import { verifyToken, verifyTokenSignature } from '../../auth/auth-core';
import { getEventBus, USER_AUTH_REVOKED, type UserAuthRevokedEvent } from '../../utils/event-bus';
import { createLogger } from '../../utils/logger';
import {
    frameVisibleTo, getBrowserFrameHubs, type BrowserFrameHubs, type BrowserHubEvent, type BrowserStreamFrame,
    type BrowserStreamSession, type BrowserStreamView,
} from './browser-frame-hub';

const logger = createLogger('BrowserStream');

export type BrowserStreamEnd = 'control' | 'expired' | 'revoked' | 'unsupported' | 'unavailable' | 'busy';

interface Conn { userId: string; end: (reason: BrowserStreamEnd) => void }

const byUser = new Map<string, Set<Conn>>();
let total = 0;
let revokeListening = false;

/** 인증 철회 구독은 하나만 — 연결마다 구독하면 이벤트 버스의 리스너 상한(50)을 넘는다 */
function listenRevocations(): void {
    if (revokeListening) return;
    revokeListening = true;
    getEventBus().on(USER_AUTH_REVOKED, ({ userId }: UserAuthRevokedEvent) => {
        for (const conn of [...(byUser.get(String(userId)) ?? [])]) conn.end('revoked');
    });
}

/** 동시 연결 자리를 잡는다 — 한도를 넘으면 false */
export function tryReserveStream(userId: string): boolean {
    const mine = byUser.get(userId)?.size ?? 0;
    return mine < BROWSER_STREAM.MAX_PER_USER && total < BROWSER_STREAM.MAX_TOTAL;
}

/** 시험 전용 */
export function browserStreamCountsForTest(): { total: number; users: number } { return { total, users: byUser.size }; }

/**
 * SSE 를 쓸 응답 — HTTP 계층 타입에 묶이지 않도록 쓰는 것만 둔다(Node `http.ServerResponse`·Express 응답이 그대로 맞는다).
 * 서비스는 HTTP 라이브러리를 import 하지 않는다 — 라우트가 응답을 넘긴다.
 */
export interface BrowserStreamSink {
    statusCode: number;
    setHeader(name: string, value: string): unknown;
    flushHeaders(): void;
    write(chunk: string): boolean;
    end(): unknown;
    on(event: 'drain' | 'close', fn: () => void): unknown;
}

/** 연결을 연 사람 — 인증 미들웨어가 확인한 사용자와 그 요청의 토큰(만료·폐기 확인에 쓴다) */
export interface BrowserStreamViewer { userId: string; token?: string }

const sseChunk = (name: string, data: unknown): string => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

/** SSE 쓰기 — 느린 받는 쪽에는 가장 최근 프레임 하나만, 프레임 아닌 줄은 상한까지 쌓는다 */
function createSseWriter(res: BrowserStreamSink, onOverflow: () => void) {
    let blocked = false;
    let frame: string | null = null;
    const queue: string[] = [];
    let closed = false;
    const flush = (): void => {
        while (!blocked && !closed) {
            const next = queue.length > 0 ? queue.shift()! : frame;
            if (next === null || next === undefined) return;
            if (next === frame) frame = null;
            blocked = !res.write(next);
        }
    };
    res.on('drain', () => { blocked = false; flush(); });
    return {
        event(name: string, data: unknown): void {
            if (closed) return;
            const chunk = sseChunk(name, data);
            if (name === 'frame') frame = chunk;
            else {
                queue.push(chunk);
                if (queue.length > BROWSER_STREAM.MAX_PENDING_EVENTS) { onOverflow(); return; }
            }
            flush();
        },
        /** 연결 유지 주석 — 막혀 있으면 보내지 않는다(이미 받는 쪽에 쌓여 있다) */
        heartbeat(): void { if (!closed && !blocked) blocked = !res.write(': hb\n\n'); },
        /** 살아 있음 이벤트 — 막혀 있으면 보내지 않는다(쌓으면 상한을 넘겨 느린 창을 끊는다). 막혀 있지 않으면 밀린 줄이 없다 */
        signal(name: string, data: unknown): void { if (!closed && !blocked) blocked = !res.write(sseChunk(name, data)); },
        close(): void { closed = true; frame = null; queue.length = 0; },
    };
}

export interface OpenStreamOptions {
    taskId: string;
    view: BrowserStreamView;
    /** 넘겨받은 화면이 아는 세대 — 다르면 바로 control 로 끝낸다 */
    epoch?: number;
    hubs?: BrowserFrameHubs;
}

/** SSE 를 열고 끝날 때까지 이어 간다. 자리는 tryReserveStream 으로 먼저 확인한다 */
export function openBrowserStream(viewer: BrowserStreamViewer, res: BrowserStreamSink, opts: OpenStreamOptions): void {
    listenRevocations();
    const { userId, token } = viewer;
    const openedAt = Date.now();
    const { taskId, view } = opts;

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let ended = false;
    let frames = 0;
    let session: BrowserStreamSession | null = null;
    let sessionKnown = false;
    let pendingFrame: BrowserStreamFrame | null = null;
    let lastSent: BrowserStreamFrame | null = null;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const intervals: Array<ReturnType<typeof setInterval>> = [];
    let unsubscribe: (() => void) | null = null;

    const out = createSseWriter(res, () => end('unavailable'));
    const conn: Conn = { userId, end: (reason) => end(reason) };
    const mine = byUser.get(userId) ?? new Set<Conn>();
    mine.add(conn);
    byUser.set(userId, mine);
    total += 1;

    function cleanup(): void {
        if (ended) return;
        ended = true;
        for (const t of timers) clearTimeout(t);
        for (const t of intervals) clearInterval(t);
        unsubscribe?.();
        unsubscribe = null;
        const set = byUser.get(userId);
        set?.delete(conn);
        if (set && set.size === 0) byUser.delete(userId);
        total -= 1;
        logger.info(`[${taskId}] 실시간 화면 닫음 view=${view} frames=${frames} ${Date.now() - openedAt}ms`);
    }

    function end(reason: BrowserStreamEnd): void {
        if (ended) return;
        out.event('end', { reason });
        out.close();
        cleanup();
        res.end();
    }

    function sendFrame(frame: BrowserStreamFrame): void {
        if (!frameVisibleTo(view, frame, session) || frame === lastSent) return;
        lastSent = frame;
        if (frames === 0) logger.info(`[${taskId}] 실시간 화면 첫 프레임 view=${view} ${Date.now() - openedAt}ms`);
        frames += 1;
        out.event('frame', { image: frame.image, url: frame.url, title: frame.title, epoch: frame.epoch, at: frame.at });
    }

    /** 이 화면이 계속 볼 수 있는 제어 상태인가 */
    function matches(s: BrowserStreamSession | null): boolean {
        if (!s) return false;
        if (view === 'live') return s.control === 'agent';
        return s.control === 'user' && (opts.epoch === undefined || s.epoch === opts.epoch);
    }

    const stateOf = (s: BrowserStreamSession | null) => ({ control: s?.control ?? 'none', epoch: s?.epoch ?? 0 });

    function onHub(ev: BrowserHubEvent): void {
        if (ended) return;
        if (ev.type === 'end') { end(ev.reason); return; }
        if (ev.type === 'ping') {
            // 데몬이 살아 있다 — 아는 제어 상태를 다시 보낸다(이 창이 볼 수 있는 상태다 — 아니면 이미 끝냈다)
            if (sessionKnown) out.signal('state', stateOf(session));
            return;
        }
        if (ev.type === 'session') {
            session = ev.session;
            sessionKnown = true;
            out.event('state', stateOf(session));
            if (!matches(session)) { end('control'); return; }
            // 제어 상태를 알기 전에 온 화면을 이제 보낸다 — screencast 는 화면이 바뀔 때만 프레임을 준다
            if (pendingFrame) sendFrame(pendingFrame);
            return;
        }
        pendingFrame = ev.frame;
        if (sessionKnown) sendFrame(ev.frame);
    }

    // req 의 close 는 본문을 다 읽으면 바로 난다 — 연결 끊김은 res 의 close 로만 본다
    res.on('close', cleanup);

    const hubs = opts.hubs ?? getBrowserFrameHubs();
    const sub = hubs.subscribe(taskId, onHub);
    if (sub.kind !== 'ok') { end(sub.kind); return; }
    if (ended) { sub.unsubscribe(); return; }
    unsubscribe = sub.unsubscribe;

    intervals.push(setInterval(() => out.heartbeat(), BROWSER_STREAM.HEARTBEAT_MS));
    // 토큰 만료 시각과 흐름 최대 길이 중 먼저 오는 때에 끊는다 — 화면이 갱신된 토큰으로 다시 연다
    const exp = token ? verifyTokenSignature(token)?.exp : undefined;
    const untilExp = typeof exp === 'number' ? exp * 1000 - Date.now() : Infinity;
    timers.push(setTimeout(() => end('expired'), Math.max(0, Math.min(BROWSER_STREAM.MAX_DURATION_MS, untilExp))));
    if (token) {
        intervals.push(setInterval(() => {
            void verifyToken(token).then((p) => { if (!p) end('revoked'); }, () => { /* 확인 실패는 다음 확인에서 */ });
        }, BROWSER_STREAM.AUTH_RECHECK_MS));
    }
}
