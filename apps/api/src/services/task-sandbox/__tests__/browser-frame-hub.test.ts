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

interface FakeProc { execId: string; killed: boolean; send: (s: string) => void; exit: () => void }

// 세션 행이 없으면 null(제어 none 에 해당)
function setup(initial: BrowserStreamSession | null = { control: 'user', epoch: 3 }) {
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
        getSession: async () => session,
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

it('여러 창이 exec 하나를 나눠 쓰고, 늦게 붙은 창은 최근 화면과 제어 상태를 바로 받는다', async () => {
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
    expect(b.events.map((e) => e.type)).toEqual(['session', 'frame']);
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
