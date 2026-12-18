/**
 * 실시간 화면 허브 — 작업마다 exec 하나를 여러 창이 나눠 쓰고, 옛 데몬은 unsupported 로 끝내며, 끊기면 다시 붙고,
 * 마지막 창이 닫히면 유예 뒤 exec 와 컨테이너 안 curl 을 정리한다. docker 대신 가짜 흐름으로 돈다.
 */
import { EventEmitter } from 'events';
import { BROWSER_STREAM, LIVE_VIEW } from '../../../config/agent-task-live-view';
import {
    BrowserFrameHubs, frameVisibleTo, toStreamFrame, type BrowserHubEvent, type BrowserStreamFrame, type BrowserStreamSession,
    type FrameHubPorts,
} from '../browser-frame-hub';
import { openBrowserStream, type BrowserStreamSink } from '../browser-stream-connection';

interface FakeProc { execId: string; killed: boolean; send: (s: string) => void; exit: () => void }

// 세션 행이 없으면 null(제어 none 에 해당)
function setup(
    initial: BrowserStreamSession | null = { control: 'user', epoch: 3 },
    opts: { getSession?: FrameHubPorts['getSession'] } = {},
) {
    const procs: FakeProc[] = [];
    const kills: string[] = [];
    let session = initial;
    const ports: FrameHubPorts = {
        spawnStream: (_taskId, execId) => {
            const em = new EventEmitter();
            const p: FakeProc = {
                execId, killed: false,
                send: (s) => em.emit('data', s),
                exit: () => em.emit('close'),
            };
            procs.push(p);
            return {
                onData: (fn) => { em.on('data', fn); },
                onClose: (fn) => { em.on('close', fn); },
                kill: () => { p.killed = true; em.emit('close'); },
            };
        },
        killStream: async (_taskId, execId) => { kills.push(execId); },
        getSession: opts.getSession ?? (async () => session),
        now: () => Date.now(),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    };
    const hubs = new BrowserFrameHubs(() => ports);
    return { hubs, procs, kills, setSession: (s: typeof session) => { session = s; } };
}

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const HELLO = line({ type: 'hello', version: 1 });
const frame = (extra: Record<string, unknown> = {}) => ({ type: 'frame', image: 'QUJD', url: 'https://example.com/', title: '예시', epoch: 3, paused: true, at: 10, ...extra });

function collector() {
    const events: BrowserHubEvent[] = [];
    return { events, fn: (ev: BrowserHubEvent) => { events.push(ev); }, frames: () => events.filter((e) => e.type === 'frame').map((e) => (e as { frame: BrowserStreamFrame }).frame) };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

it('여러 창이 exec 하나를 나눠 쓰고, 늦게 붙은 창은 최근 화면을 바로, 제어 상태는 새로 읽어 받는다', async () => {
    const s = setup();
    const a = collector();
    const r1 = s.hubs.subscribe('t1', a.fn);
    expect(r1.kind).toBe('ok');
    await jest.advanceTimersByTimeAsync(0);
    expect(a.events[0]).toEqual({ type: 'session', session: { control: 'user', epoch: 3 } });
    s.procs[0].send(HELLO + line(frame()));
    expect(a.frames()).toHaveLength(1);

    const b = collector();
    s.hubs.subscribe('t1', b.fn);
    expect(s.procs).toHaveLength(1);
    expect(b.events.map((e) => e.type)).toEqual(['frame']);
    await jest.advanceTimersByTimeAsync(0);
    expect(b.events.map((e) => e.type)).toEqual(['frame', 'session']);
    // 이미 받은 창 A 에게는 같은 값을 다시 알리지 않는다
    expect(a.events.filter((e) => e.type === 'session')).toHaveLength(1);
    s.procs[0].send(line(frame({ image: 'REVG', at: 11 })));
    expect(a.frames().map((f) => f.image)).toEqual(['QUJD', 'REVG']);
    expect(b.frames().map((f) => f.image)).toEqual(['QUJD', 'REVG']);
});

it('제어권·세대가 바뀌면 다시 읽을 때 session 을 알린다', async () => {
    const s = setup();
    const a = collector();
    s.hubs.subscribe('t1', a.fn);
    await jest.advanceTimersByTimeAsync(0);
    s.setSession({ control: 'agent', epoch: 3 });
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.SESSION_RECHECK_MS);
    expect(a.events.filter((e) => e.type === 'session')).toEqual([
        { type: 'session', session: { control: 'user', epoch: 3 } },
        { type: 'session', session: { control: 'agent', epoch: 3 } },
    ]);
    // 그대로면 다시 알리지 않는다
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.SESSION_RECHECK_MS * 3);
    expect(a.events.filter((e) => e.type === 'session')).toHaveLength(2);
});

it('hello 없이 not_found 로 끝나면(옛 데몬) unsupported 로 끝내고, 잠시 그 작업은 exec 하지 않는다', async () => {
    const s = setup();
    const a = collector();
    s.hubs.subscribe('t1', a.fn);
    s.procs[0].send(line({ ok: false, error: 'not_found' }));
    s.procs[0].exit();
    expect(a.events.at(-1)).toEqual({ type: 'end', reason: 'unsupported' });
    expect(s.kills).toEqual([s.procs[0].execId]);
    expect(s.hubs.subscribe('t1', jest.fn())).toEqual({ kind: 'unsupported' });
    expect(s.procs).toHaveLength(1);
    expect(s.hubs.activeTasks).toBe(0);
});

it('hello 를 받고 오래 산 흐름이 끊기면 다시 붙고, hello 없이 연달아 끊기면 unavailable 로 끝낸다', async () => {
    const s = setup();
    const a = collector();
    s.hubs.subscribe('t1', a.fn);
    s.procs[0].send(HELLO + line(frame()));
    await jest.advanceTimersByTimeAsync(10_000);
    s.procs[0].exit();
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.RESTART_DELAY_MS);
    expect(s.procs).toHaveLength(2);
    for (let i = 1; i <= BROWSER_STREAM.MAX_RESTART_FAILURES; i++) {
        s.procs[i].exit();
        await jest.advanceTimersByTimeAsync(BROWSER_STREAM.RESTART_DELAY_MS);
    }
    expect(s.procs).toHaveLength(1 + BROWSER_STREAM.MAX_RESTART_FAILURES);
    expect(a.events.at(-1)).toEqual({ type: 'end', reason: 'unavailable' });
    expect(s.hubs.activeTasks).toBe(0);
});

it('마지막 창이 닫히면 유예 뒤 exec 를 끝내고 컨테이너 안 curl 도 정리한다 — 유예 안에 다시 붙으면 그대로 쓴다', async () => {
    const s = setup();
    const r1 = s.hubs.subscribe('t1', jest.fn());
    s.procs[0].send(HELLO);
    if (r1.kind !== 'ok') throw new Error('subscribe');
    r1.unsubscribe();
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.IDLE_GRACE_MS - 1);
    const r2 = s.hubs.subscribe('t1', jest.fn());
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.IDLE_GRACE_MS * 2);
    expect(s.procs[0].killed).toBe(false);
    if (r2.kind !== 'ok') throw new Error('subscribe');
    r2.unsubscribe();
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.IDLE_GRACE_MS);
    expect(s.procs[0].killed).toBe(true);
    expect(s.kills).toEqual([s.procs[0].execId]);
    expect(s.hubs.activeTasks).toBe(0);
    // 끝난 뒤에는 제어 상태를 더 읽지 않는다
    expect(jest.getTimerCount()).toBe(0);
});

it('창 A 가 빠진 직후 붙은 창 B 는 읽어 둔 제어 상태가 아니라 붙은 뒤 새로 읽은 값을 받는다 — 넘겨받는 중에 읽어 둔 값으로 판단하지 않는다', async () => {
    const s = setup({ control: 'agent', epoch: 1 });
    const a = collector();
    const r1 = s.hubs.subscribe('t1', a.fn);
    await jest.advanceTimersByTimeAsync(0);
    s.procs[0].send(HELLO + line(frame({ epoch: 1, paused: false })));
    // 넘겨받기를 시작했다 — 다음 확인이 handing_over 를 읽고, 실시간 창 A 는 끝나 빠진다
    s.setSession({ control: 'handing_over', epoch: 2 });
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.SESSION_RECHECK_MS);
    expect(a.events.filter((e) => e.type === 'session').at(-1)).toEqual({ type: 'session', session: { control: 'handing_over', epoch: 2 } });
    if (r1.kind !== 'ok') throw new Error('subscribe');
    r1.unsubscribe();
    // 넘겨받기를 마쳤고 다음 확인 전에 넘겨받은 창 B 가 붙는다
    s.setSession({ control: 'user', epoch: 2 });
    const b = collector();
    s.hubs.subscribe('t1', b.fn);
    expect(b.events.filter((e) => e.type === 'session')).toEqual([]);
    await jest.advanceTimersByTimeAsync(0);
    expect(b.events.filter((e) => e.type === 'session')).toEqual([{ type: 'session', session: { control: 'user', epoch: 2 } }]);
    // 같은 exec 를 이어 쓰고, 데몬이 다시 보낸 화면을 받는다
    expect(s.procs).toHaveLength(1);
    s.procs[0].send(line(frame({ epoch: 2, paused: true, image: 'VVNFUg==', at: 20 })));
    expect(b.frames().at(-1)?.image).toBe('VVNFUg==');
    // 같은 값을 다시 읽어도 B 에게 또 알리지 않는다
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.SESSION_RECHECK_MS * 2);
    expect(b.events.filter((e) => e.type === 'session')).toHaveLength(1);
});

/** 이 허브에 붙은 SSE 창 하나 — 보낸 이벤트를 모은다 */
function sseClient(hubs: BrowserFrameHubs, view: 'live' | 'takeover', epoch?: number) {
    const res = new EventEmitter() as EventEmitter & BrowserStreamSink;
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    Object.assign(res, {
        statusCode: 0, setHeader: () => undefined, flushHeaders: () => undefined,
        write: (c: string) => {
            const m = /^event: (\w+)\ndata: (.*)\n\n$/s.exec(c);
            if (m) events.push({ event: m[1], data: JSON.parse(m[2]) as Record<string, unknown> });
            return true;
        },
        end: () => { res.emit('close'); },
    });
    openBrowserStream({ userId: 'u-hub' }, res, { taskId: 't1', view, epoch, hubs });
    return { res, events, ended: () => events.find((e) => e.event === 'end')?.data.reason ?? null };
}

it('SSE 연결 — 넘겨받은 창이 막 빠진 실시간 창의 허브에 붙어도 control 로 바로 끝나지 않고 넘겨받은 화면을 받는다', async () => {
    const s = setup({ control: 'agent', epoch: 1 });
    const sse = (view: 'live' | 'takeover', epoch?: number) => sseClient(s.hubs, view, epoch);
    const live = sse('live');
    await jest.advanceTimersByTimeAsync(0);
    s.procs[0].send(HELLO + line(frame({ epoch: 1, paused: false })));
    s.setSession({ control: 'handing_over', epoch: 2 });
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.SESSION_RECHECK_MS);
    expect(live.ended()).toBe('control');
    s.setSession({ control: 'user', epoch: 2 });
    const takeover = sse('takeover', 2);
    await jest.advanceTimersByTimeAsync(0);
    s.procs[0].send(line(frame({ epoch: 2, paused: true, image: 'VVNFUg==', at: 20 })));
    expect(takeover.ended()).toBeNull();
    expect(takeover.events.map((e) => e.event)).toEqual(['state', 'frame']);
    expect(takeover.events[1].data).toMatchObject({ image: 'VVNFUg==', epoch: 2 });
    takeover.res.emit('close');
});

it('데몬의 주기 신호(ping)를 창들에게 넘기고, SSE 창은 화면이 그대로여도 그때마다 제어 상태를 다시 받는다', async () => {
    const s = setup({ control: 'agent', epoch: 1 });
    const a = collector();
    s.hubs.subscribe('t1', a.fn);
    const live = sseClient(s.hubs, 'live');
    await jest.advanceTimersByTimeAsync(0);
    s.procs[0].send(HELLO + line(frame({ epoch: 1, paused: false })) + line({ type: 'ping' }));
    expect(a.events.map((e) => e.type)).toEqual(['session', 'frame', 'ping']);
    // 화면이 그대로라 프레임은 더 오지 않는다 — 데몬 신호만 온다
    s.procs[0].send(line({ type: 'ping' }) + line({ type: 'ping' }));
    expect(live.events.map((e) => e.event)).toEqual(['state', 'frame', 'state', 'state', 'state']);
    expect(live.events.filter((e) => e.event === 'state').map((e) => e.data)).toEqual(Array(4).fill({ control: 'agent', epoch: 1 }));
    expect(live.ended()).toBeNull();
    live.res.emit('close');
});

it('창이 붙기 전에 시작한 확인이 늦게 끝나도 그 낡은 값으로 새 창을 판단하지 않는다', async () => {
    let session: BrowserStreamSession | null = { control: 'handing_over', epoch: 2 };
    const pending: Array<() => void> = [];
    // 읽기를 손으로 끝낸다 — 읽기를 시작한 때의 값을 돌려준다
    const s = setup(null, {
        getSession: () => {
            const seen = session;
            return new Promise((resolve) => { pending.push(() => resolve(seen)); });
        },
    });
    const a = collector();
    s.hubs.subscribe('t1', a.fn);
    // A 의 첫 확인(handing_over 를 읽음)이 아직 끝나지 않은 채 넘겨받기가 끝나고 B 가 붙는다
    session = { control: 'user', epoch: 2 };
    const b = collector();
    s.hubs.subscribe('t1', b.fn);
    expect(pending).toHaveLength(2);
    pending[1]();
    await jest.advanceTimersByTimeAsync(0);
    pending[0]();
    await jest.advanceTimersByTimeAsync(0);
    expect(b.events.filter((e) => e.type === 'session')).toEqual([{ type: 'session', session: { control: 'user', epoch: 2 } }]);
    // A 도 늦게 끝난 낡은 값이 아니라 마지막 값을 받는다
    expect(a.events.filter((e) => e.type === 'session')).toEqual([{ type: 'session', session: { control: 'user', epoch: 2 } }]);
});

it('창 A 가 빠지고 exec 가 끝난 뒤(유예가 지나 허브가 정리됐거나 유예 중 흐름이 끊겼다) 붙은 창 B 에게는 새 exec 로 화면을 보낸다', async () => {
    const s = setup({ control: 'agent', epoch: 2 });
    const a = collector();
    const r1 = s.hubs.subscribe('t1', a.fn);
    s.procs[0].send(HELLO + line(frame({ epoch: 2, paused: false })));
    if (r1.kind !== 'ok') throw new Error('subscribe');
    r1.unsubscribe();
    await jest.advanceTimersByTimeAsync(BROWSER_STREAM.IDLE_GRACE_MS);
    expect(s.procs[0].killed).toBe(true);
    expect(s.hubs.activeTasks).toBe(0);
    const b = collector();
    s.hubs.subscribe('t1', b.fn);
    await jest.advanceTimersByTimeAsync(0);
    expect(s.procs).toHaveLength(2);
    s.procs[1].send(HELLO + line(frame({ epoch: 2, paused: false, image: 'TkVX', at: 30 })));
    expect(b.frames().map((f) => f.image)).toEqual(['TkVX']);
    expect(b.events.filter((e) => e.type === 'session')).toEqual([{ type: 'session', session: { control: 'agent', epoch: 2 } }]);

    // 유예 중 흐름이 스스로 끊긴 허브에 붙어도 새 exec 를 연다
    const c = collector();
    const r2 = s.hubs.subscribe('t2', c.fn);
    s.procs[2].send(HELLO);
    if (r2.kind !== 'ok') throw new Error('subscribe');
    r2.unsubscribe();
    s.procs[2].exit();
    const d = collector();
    s.hubs.subscribe('t2', d.fn);
    expect(s.procs).toHaveLength(4);
    s.procs[3].send(HELLO + line(frame({ epoch: 2, paused: false, image: 'QUdBSU4=', at: 40 })));
    expect(d.frames().map((f) => f.image)).toEqual(['QUdBSU4=']);
});

it('조각으로 온 줄을 이어 읽고, 상한을 넘는 줄은 통째로 버린다', () => {
    const s = setup();
    const a = collector();
    s.hubs.subscribe('t1', a.fn);
    const text = HELLO + line(frame());
    s.procs[0].send(text.slice(0, 7));
    s.procs[0].send(text.slice(7, 40));
    s.procs[0].send(text.slice(40));
    expect(a.frames()).toHaveLength(1);
    const huge = 'A'.repeat(Math.ceil(LIVE_VIEW.FRAME_MAX_BYTES * 4 / 3) + 128 * 1024);
    const big = line(frame({ image: huge, at: 12 }));
    s.procs[0].send(big.slice(0, big.length / 2));
    s.procs[0].send(big.slice(big.length / 2));
    s.procs[0].send(line(frame({ image: 'R0hJ', at: 13 })));
    expect(a.frames().map((f) => f.image)).toEqual(['QUJD', 'R0hJ']);
});

it('작업 수 상한을 넘으면 busy — 이미 있는 작업에는 붙는다', () => {
    const s = setup();
    for (let i = 0; i < BROWSER_STREAM.MAX_TASKS; i++) expect(s.hubs.subscribe(`t${i}`, jest.fn()).kind).toBe('ok');
    expect(s.hubs.subscribe('extra', jest.fn())).toEqual({ kind: 'busy' });
    expect(s.hubs.subscribe('t0', jest.fn()).kind).toBe('ok');
});

it('closeTask 는 그 작업의 창을 unavailable 로 끝낸다', () => {
    const s = setup();
    const a = collector();
    s.hubs.subscribe('t1', a.fn);
    s.hubs.closeTask('t1');
    expect(a.events.at(-1)).toEqual({ type: 'end', reason: 'unavailable' });
    expect(s.procs[0].killed).toBe(true);
});

describe('frameVisibleTo', () => {
    const f = (paused: boolean, epoch: number) => toStreamFrame({ image: 'QUJD', paused, epoch, at: 1 })!;
    it.each([
        ['takeover', true, 3, { control: 'user', epoch: 3 }, true],
        ['takeover', true, 2, { control: 'user', epoch: 3 }, false],
        ['takeover', false, 3, { control: 'user', epoch: 3 }, false],
        ['takeover', true, 3, { control: 'handing_over', epoch: 3 }, false],
        ['live', false, 3, { control: 'agent', epoch: 3 }, true],
        ['live', false, 2, { control: 'agent', epoch: 3 }, true],
        ['live', false, 4, { control: 'agent', epoch: 3 }, false],
        ['live', true, 3, { control: 'agent', epoch: 3 }, false],
        ['live', false, 3, { control: 'user', epoch: 3 }, false],
    ] as const)('%s paused=%s epoch=%s %o → %s', (view, paused, epoch, session, expected) => {
        expect(frameVisibleTo(view, f(paused, epoch), session)).toBe(expected);
    });
    it('제어 상태를 모르면 보이지 않는다', () => {
        expect(frameVisibleTo('live', f(false, 0), null)).toBe(false);
    });
});

describe('toStreamFrame', () => {
    it('형식이 틀리면 null', () => {
        expect(toStreamFrame({ image: '', epoch: 1, paused: false })).toBeNull();
        expect(toStreamFrame({ image: 'QUJD', epoch: 1.5, paused: false })).toBeNull();
        expect(toStreamFrame({ image: 'QUJD', epoch: 1, paused: 'no' })).toBeNull();
    });
    it('크기 상한을 넘는 이미지는 버리고, 주소·제목은 상한에서 자른다', () => {
        expect(toStreamFrame({ image: 'A'.repeat(Math.ceil(LIVE_VIEW.FRAME_MAX_BYTES * 4 / 3) + 8), epoch: 1, paused: false })).toBeNull();
        const out = toStreamFrame({ image: 'QUJD', epoch: 1, paused: false, url: 'u'.repeat(5000), title: 't'.repeat(500), at: 5 })!;
        expect(out.url).toHaveLength(2000);
        expect(out.title).toHaveLength(300);
        expect(out.at).toBe(5);
    });
});
