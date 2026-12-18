/**
 * 실시간 화면 SSE 연결 — 이 창에 보일 화면만 보내고(넘겨받은 화면은 사용자 제어 중 같은 세대만, 작업 화면은 에이전트 제어 중만),
 * 느린 받는 쪽에는 가장 최근 화면만, 제어권이 바뀌거나 인증이 끝나면 end 를 보내고 닫는다. 허브는 가짜다.
 */
import { EventEmitter } from 'events';

const verifyToken = jest.fn();
const verifyTokenSignature = jest.fn();
jest.mock('../../../auth/auth-core', () => ({ verifyToken, verifyTokenSignature }));

import { BROWSER_STREAM } from '../../../config/agent-task-live-view';
import { emitUserAuthRevoked } from '../../../utils/event-bus';
import type { BrowserFrameHubs, BrowserHubEvent, BrowserStreamFrame } from '../browser-frame-hub';
import { browserStreamCountsForTest, openBrowserStream, tryReserveStream, type OpenStreamOptions } from '../browser-stream-connection';

function fakeHubs(result: 'ok' | 'unsupported' | 'busy' = 'ok') {
    const state: { listener: ((ev: BrowserHubEvent) => void) | null; unsubscribed: number } = { listener: null, unsubscribed: 0 };
    const hubs = {
        subscribe: (_taskId: string, fn: (ev: BrowserHubEvent) => void) => {
            if (result !== 'ok') return { kind: result };
            state.listener = fn;
            return { kind: 'ok', unsubscribe: () => { state.unsubscribed += 1; } };
        },
    } as unknown as BrowserFrameHubs;
    return { hubs, state, emit: (ev: BrowserHubEvent) => state.listener!(ev) };
}

function fakeRes() {
    const em = new EventEmitter() as EventEmitter & Record<string, unknown>;
    const chunks: string[] = [];
    let writable = true;
    Object.assign(em, {
        statusCode: 0, headers: {} as Record<string, string>, ended: false,
        setHeader(k: string, v: string) { (em.headers as Record<string, string>)[k.toLowerCase()] = v; },
        flushHeaders() { /* noop */ },
        write(c: string) { chunks.push(c); return writable; },
        end() { em.ended = true; em.emit('close'); },
    });
    return {
        res: em, chunks,
        setWritable: (w: boolean) => { writable = w; },
        events: () => chunks.join('').split('\n\n').filter((b) => b.startsWith('event:')).map((b) => {
            const [ev, data] = b.split('\n');
            return { event: ev.slice('event: '.length), data: JSON.parse(data.slice('data: '.length)) };
        }),
    };
}

const viewer = (userId = 'u1', token?: string) => ({ userId, token });
const frame = (extra: Partial<BrowserStreamFrame> = {}): BrowserStreamFrame => ({ image: 'QUJD', url: 'https://example.com/', title: '예시', epoch: 3, paused: true, at: 1, ...extra });

function open(opts: Partial<OpenStreamOptions> = {}, hubResult: 'ok' | 'unsupported' | 'busy' = 'ok', token?: string, userId = 'u1') {
    const h = fakeHubs(hubResult);
    const r = fakeRes();
    openBrowserStream(viewer(userId, token), r.res as never, { taskId: 't1', view: 'takeover', hubs: h.hubs, ...opts });
    return { ...h, ...r };
}

beforeEach(() => {
    jest.useFakeTimers();
    verifyToken.mockReset();
    verifyTokenSignature.mockReset();
});
afterEach(() => { jest.useRealTimers(); });

it('SSE 머리를 쓰고, 넘겨받은 화면에는 사용자 제어 중 같은 세대의 화면만 보낸다', () => {
    const s = open({ epoch: 3 });
    expect(s.res.statusCode).toBe(200);
    expect((s.res.headers as Record<string, string>)['content-type']).toMatch(/^text\/event-stream/);
    expect((s.res.headers as Record<string, string>)['x-accel-buffering']).toBe('no');
    s.emit({ type: 'session', session: { control: 'user', epoch: 3 } });
    s.emit({ type: 'frame', frame: frame() });
    s.emit({ type: 'frame', frame: frame({ paused: false, at: 2 }) });
    s.emit({ type: 'frame', frame: frame({ epoch: 2, at: 3 }) });
    expect(s.events()).toEqual([
        { event: 'state', data: { control: 'user', epoch: 3 } },
        { event: 'frame', data: { image: 'QUJD', url: 'https://example.com/', title: '예시', epoch: 3, at: 1 } },
    ]);
    s.res.emit('close');
});

it('제어 상태를 알기 전에 온 화면은 상태를 알게 되면 보낸다', () => {
    const s = open();
    s.emit({ type: 'frame', frame: frame() });
    expect(s.events()).toEqual([]);
    s.emit({ type: 'session', session: { control: 'user', epoch: 3 } });
    expect(s.events().map((e) => e.event)).toEqual(['state', 'frame']);
    s.res.emit('close');
});

it('제어권이 에이전트로 돌아가면 state 와 end(control) 를 보내고 닫는다', () => {
    const s = open({ epoch: 3 });
    s.emit({ type: 'session', session: { control: 'user', epoch: 3 } });
    s.emit({ type: 'session', session: { control: 'agent', epoch: 3 } });
    expect(s.events().slice(-2)).toEqual([
        { event: 'state', data: { control: 'agent', epoch: 3 } },
        { event: 'end', data: { reason: 'control' } },
    ]);
    expect(s.res.ended).toBe(true);
    expect(s.state.unsubscribed).toBe(1);
    expect(browserStreamCountsForTest()).toEqual({ total: 0, users: 0 });
});

it('화면이 아는 세대와 지금 세대가 다르면 바로 끝낸다', () => {
    const s = open({ epoch: 4 });
    s.emit({ type: 'session', session: { control: 'user', epoch: 3 } });
    expect(s.events().at(-1)).toEqual({ event: 'end', data: { reason: 'control' } });
});

it('실시간 작업 화면에는 에이전트 제어 중 화면만 보내고, 사용자가 넘겨받으면 끝낸다', () => {
    const s = open({ view: 'live' });
    s.emit({ type: 'session', session: { control: 'agent', epoch: 3 } });
    s.emit({ type: 'frame', frame: frame({ paused: false }) });
    s.emit({ type: 'frame', frame: frame({ paused: true, at: 2 }) });
    s.emit({ type: 'session', session: { control: 'handing_over', epoch: 3 } });
    expect(s.events().map((e) => e.event)).toEqual(['state', 'frame', 'state', 'end']);
    expect(s.events()[1].data.at).toBe(1);
});

it('받는 쪽이 느리면 drain 까지 가장 최근 화면 하나만 남긴다', () => {
    const s = open();
    s.emit({ type: 'session', session: { control: 'user', epoch: 3 } });
    s.setWritable(false);
    s.emit({ type: 'frame', frame: frame({ at: 1 }) });
    s.emit({ type: 'frame', frame: frame({ at: 2, image: 'Mg==' }) });
    s.emit({ type: 'frame', frame: frame({ at: 3, image: 'Mw==' }) });
    expect(s.events().filter((e) => e.event === 'frame').map((e) => e.data.at)).toEqual([1]);
    s.setWritable(true);
    s.res.emit('drain');
    expect(s.events().filter((e) => e.event === 'frame').map((e) => e.data.at)).toEqual([1, 3]);
    s.res.emit('close');
});

it('인증이 철회되면 그 사용자의 연결을 끝낸다', () => {
    const mine = open();
    const other = open({}, 'ok', undefined, 'u2');
    emitUserAuthRevoked({ userId: 'u1', reason: 'password_changed' });
    expect(mine.events().at(-1)).toEqual({ event: 'end', data: { reason: 'revoked' } });
    expect(other.res.ended).toBe(false);
    other.res.emit('close');
});

it('토큰 만료 시각과 흐름 최대 길이 중 먼저 오는 때에 expired 로 끝낸다', () => {
    verifyTokenSignature.mockReturnValue({ exp: Math.floor((Date.now() + 5000) / 1000) });
    const s = open({}, 'ok', 'tok');
    jest.advanceTimersByTime(4000);
    expect(s.res.ended).toBe(false);
    jest.advanceTimersByTime(1000);
    expect(s.events().at(-1)).toEqual({ event: 'end', data: { reason: 'expired' } });

    const k = open({}, 'ok', undefined);
    jest.advanceTimersByTime(BROWSER_STREAM.MAX_DURATION_MS);
    expect(k.events().at(-1)).toEqual({ event: 'end', data: { reason: 'expired' } });
});

it('토큰을 다시 확인해 폐기됐으면(로그아웃) revoked 로 끝낸다', async () => {
    verifyTokenSignature.mockReturnValue({ exp: Math.floor((Date.now() + 3_600_000) / 1000) });
    verifyToken.mockResolvedValue(null);
    const s = open({}, 'ok', 'tok');
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.AUTH_RECHECK_MS);
    expect(verifyToken).toHaveBeenCalledWith('tok');
    expect(s.events().at(-1)).toEqual({ event: 'end', data: { reason: 'revoked' } });
});

it('연결 유지 주석을 보낸다', () => {
    const s = open();
    jest.advanceTimersByTime(BROWSER_STREAM.HEARTBEAT_MS);
    expect(s.chunks).toContain(': hb\n\n');
    s.res.emit('close');
});

it('데몬 신호(ping)마다 아는 제어 상태를 다시 보낸다 — 모를 때는 보내지 않고, 막혀 있으면 쌓지 않는다', () => {
    const s = open({ view: 'live' });
    // 실패해도 연결을 닫는다 — 열린 채 남으면 뒤의 연결 수 시험까지 깨진다
    try {
        // 제어 상태를 알기 전에는 보낼 값이 없다
        s.emit({ type: 'ping' });
        expect(s.events()).toEqual([]);
        s.emit({ type: 'session', session: { control: 'agent', epoch: 3 } });
        s.emit({ type: 'frame', frame: frame({ paused: false }) });
        s.emit({ type: 'ping' });
        s.emit({ type: 'ping' });
        expect(s.events()).toEqual([
            { event: 'state', data: { control: 'agent', epoch: 3 } },
            { event: 'frame', data: { image: 'QUJD', url: 'https://example.com/', title: '예시', epoch: 3, at: 1 } },
            { event: 'state', data: { control: 'agent', epoch: 3 } },
            { event: 'state', data: { control: 'agent', epoch: 3 } },
        ]);

        // 받는 쪽이 막혀 있으면 신호는 건너뛴다 — 쌓아 두면 상한을 넘겨 느린 창을 끊는다
        s.setWritable(false);
        s.emit({ type: 'ping' });
        const sent = s.chunks.length;
        for (let i = 0; i <= BROWSER_STREAM.MAX_PENDING_EVENTS; i++) s.emit({ type: 'ping' });
        expect(s.chunks).toHaveLength(sent);
        expect(s.res.ended).toBe(false);
        s.setWritable(true);
        s.res.emit('drain');
        s.emit({ type: 'ping' });
        expect(s.events().at(-1)).toEqual({ event: 'state', data: { control: 'agent', epoch: 3 } });
        expect(s.events().filter((e) => e.event === 'end')).toEqual([]);
    } finally {
        s.res.emit('close');
    }
});

it('허브가 옛 데몬·한도로 거절하면 그 이유로 바로 끝내고 자리를 돌려준다', () => {
    const a = open({}, 'unsupported');
    expect(a.events()).toEqual([{ event: 'end', data: { reason: 'unsupported' } }]);
    const b = open({}, 'busy');
    expect(b.events()).toEqual([{ event: 'end', data: { reason: 'busy' } }]);
    expect(browserStreamCountsForTest()).toEqual({ total: 0, users: 0 });
});

it('한 사용자의 동시 연결 한도를 센다 — 닫으면 자리가 돌아온다', () => {
    const opened = Array.from({ length: BROWSER_STREAM.MAX_PER_USER }, () => open());
    expect(tryReserveStream('u1')).toBe(false);
    expect(tryReserveStream('u2')).toBe(true);
    opened[0].res.emit('close');
    expect(tryReserveStream('u1')).toBe(true);
    for (const o of opened.slice(1)) o.res.emit('close');
    expect(browserStreamCountsForTest()).toEqual({ total: 0, users: 0 });
});
