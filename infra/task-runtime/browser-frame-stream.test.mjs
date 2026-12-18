/**
 * browser-frame-stream 테스트 — 구독자가 있을 때만 screencast 를 켜고, 간격 안의 프레임은 가장 최근 것만 남기며,
 * 탭이 바뀌면 옮겨 붙고, 느린 받는 쪽에는 가장 최근 프레임만 보낸다. 가짜 CDP·가짜 시계로 돈다.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createFrameStream, createNdjsonWriter } from './browser-frame-stream.mjs';

function fakeClock() {
    let t = 1000;
    let seq = 0;
    const timers = new Map();
    return {
        now: () => t,
        timers: {
            setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: t + ms }); return id; },
            clearTimeout: (id) => { timers.delete(id); },
            setInterval: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: t + ms, every: ms }); return id; },
            clearInterval: (id) => { timers.delete(id); },
        },
        async advance(ms) {
            const until = t + ms;
            for (;;) {
                const due = [...timers.entries()].filter(([, v]) => v.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
                if (!due) break;
                const [id, v] = due;
                t = v.at;
                if (v.every) v.at += v.every; else timers.delete(id);
                v.fn();
                await flush();
            }
            t = until;
            await flush();
        },
    };
}

const flush = () => new Promise((r) => setImmediate(r));

function fakePage(name) {
    let closed = false;
    return { name, url: () => `https://example.com/${name}`, isClosed: () => closed, close: () => { closed = true; } };
}

function fakeCdp(log) {
    const em = new EventEmitter();
    return {
        em,
        on: (ev, fn) => em.on(ev, fn),
        off: (ev, fn) => em.off(ev, fn),
        send: async (method, params) => { log.push([method, params]); return {}; },
        detach: async () => { log.push(['detach']); },
        frame: (data, sessionId = 1) => em.emit('Page.screencastFrame', { data, sessionId }),
    };
}

function setup({ captureImage = 'shot' } = {}) {
    const clock = fakeClock();
    const log = [];
    const cdps = new Map();
    let page = fakePage('a');
    let state = { epoch: 3, paused: false };
    const stream = createFrameStream({
        currentPage: () => page,
        openCdp: async (p) => { const c = fakeCdp(log); cdps.set(p.name, c); log.push(['open', p.name]); return c; },
        capture: async () => captureImage,
        meta: (p) => ({ url: p.url(), title: `T-${p.name}` }),
        tag: () => state,
        screencast: { format: 'jpeg' },
        minIntervalMs: 200,
        retargetMs: 500,
        timers: clock.timers,
        now: clock.now,
    });
    return {
        stream, clock, log, cdps,
        setPage: (p) => { page = p; },
        setState: (s) => { state = s; },
    };
}

test('첫 구독에 screencast 를 켜고 지금 화면을 한 장 바로 보낸다', async () => {
    const s = setup();
    const got = [];
    s.stream.subscribe((f) => got.push(f));
    await flush(); await flush();
    assert.deepEqual(s.log.slice(0, 2), [['open', 'a'], ['Page.startScreencast', { format: 'jpeg' }]]);
    assert.equal(got.length, 1);
    assert.deepEqual(got[0], { type: 'frame', image: 'shot', url: 'https://example.com/a', title: 'T-a', epoch: 3, paused: false, at: 1000 });
});

test('간격 안에 온 프레임은 가장 최근 것 하나만 간격이 지나면 보내고, ack 는 늘 보낸다', async () => {
    const s = setup();
    const got = [];
    s.stream.subscribe((f) => got.push(f.image));
    await flush(); await flush();
    const cdp = s.cdps.get('a');
    cdp.frame('f1', 11);
    cdp.frame('f2', 12);
    cdp.frame('f3', 13);
    await flush();
    assert.deepEqual(got, ['shot']);
    await s.clock.advance(200);
    assert.deepEqual(got, ['shot', 'f3']);
    const acks = s.log.filter(([m]) => m === 'Page.screencastFrameAck').map(([, p]) => p.sessionId);
    assert.deepEqual(acks, [11, 12, 13]);
});

test('프레임에는 받은 때의 세대·사용자 제어 여부가 실린다', async () => {
    const s = setup();
    const got = [];
    s.stream.subscribe((f) => got.push(f));
    await flush(); await flush();
    s.setState({ epoch: 4, paused: true });
    await s.clock.advance(300);
    s.cdps.get('a').frame('user-screen');
    assert.equal(got.at(-1).image, 'user-screen');
    assert.equal(got.at(-1).epoch, 4);
    assert.equal(got.at(-1).paused, true);
});

test('refresh — 화면이 그대로여도 바뀐 꼬리표로 한 장 다시 보낸다, 구독자가 없으면 찍지 않는다', async () => {
    const s = setup();
    const got = [];
    const off = s.stream.subscribe((f) => got.push(f));
    await flush(); await flush();
    s.setState({ epoch: 5, paused: true });
    await s.clock.advance(300);
    s.stream.refresh();
    await flush(); await flush();
    assert.equal(got.length, 2);
    assert.deepEqual([got[1].epoch, got[1].paused], [5, true]);
    off();
    await flush();
    s.stream.refresh();
    await flush(); await flush();
    assert.equal(got.length, 2);
});

test('지금 탭이 바뀌면 옛 탭의 screencast 를 끄고 새 탭에 붙어 한 장 보낸다', async () => {
    const s = setup({ captureImage: 'fresh' });
    const got = [];
    s.stream.subscribe((f) => got.push(`${f.url}|${f.image}`));
    await flush(); await flush();
    s.setPage(fakePage('b'));
    await s.clock.advance(500);
    await flush();
    const methods = s.log.map(([m, p]) => (m === 'open' ? `open:${p}` : m));
    assert.ok(methods.indexOf('Page.stopScreencast') > methods.indexOf('open:a'));
    assert.ok(methods.indexOf('open:b') > methods.indexOf('Page.stopScreencast'));
    assert.equal(got.at(-1), 'https://example.com/b|fresh');
    // 옛 탭에서 늦게 온 프레임은 보내지 않는다
    s.cdps.get('a').frame('late');
    await s.clock.advance(300);
    assert.ok(!got.some((g) => g.endsWith('|late')));
});

test('마지막 구독이 끝나면 screencast 를 끄고, 다시 구독하면 새로 켠다', async () => {
    const s = setup();
    const off = s.stream.subscribe(() => {});
    await flush(); await flush();
    off();
    await flush(); await flush();
    assert.equal(s.stream.subscriberCount, 0);
    assert.ok(s.log.some(([m]) => m === 'Page.stopScreencast'));
    s.log.length = 0;
    s.stream.subscribe(() => {});
    await flush(); await flush();
    assert.deepEqual(s.log.slice(0, 2), [['open', 'a'], ['Page.startScreencast', { format: 'jpeg' }]]);
});

test('지금 탭 그대로인 확인을 거친 뒤에도 마지막 구독이 끝났다 다시 구독하면 새로 켜고 한 장 보낸다', async () => {
    const s = setup();
    const off = s.stream.subscribe(() => {});
    await flush(); await flush();
    // 탭이 그대로인 확인 — 이 확인이 끝난 뒤에도 다음 확인을 막지 않아야 한다
    await s.clock.advance(500);
    off();
    await flush(); await flush();
    s.log.length = 0;
    const got = [];
    s.stream.subscribe((f) => got.push(f.image));
    await flush(); await flush();
    assert.deepEqual(s.log.slice(0, 2), [['open', 'a'], ['Page.startScreencast', { format: 'jpeg' }]]);
    assert.deepEqual(got, ['shot']);
});

test('지금 탭 그대로인 확인을 거친 뒤에 탭이 바뀌어도 새 탭으로 옮겨 붙는다', async () => {
    const s = setup({ captureImage: 'fresh' });
    const got = [];
    s.stream.subscribe((f) => got.push(`${f.url}|${f.image}`));
    await flush(); await flush();
    await s.clock.advance(500);
    await s.clock.advance(500);
    s.setPage(fakePage('b'));
    await s.clock.advance(500);
    await flush();
    assert.ok(s.log.some(([m, p]) => m === 'open' && p === 'b'));
    assert.equal(got.at(-1), 'https://example.com/b|fresh');
});

test('탭이 없으면 붙지 않고, 생기면 다음 확인에서 붙는다', async () => {
    const s = setup();
    s.setPage(null);
    const got = [];
    s.stream.subscribe((f) => got.push(f.image));
    await flush(); await flush();
    assert.equal(s.log.length, 0);
    s.setPage(fakePage('c'));
    await s.clock.advance(500);
    await flush();
    assert.deepEqual(got, ['shot']);
});

test('CDP 를 열지 못하거나 screencast 를 켜지 못해도 던지지 않고 다음 확인에서 다시 붙는다', async () => {
    const clock = fakeClock();
    let opens = 0;
    const stream = createFrameStream({
        currentPage: () => fakePage('a'),
        openCdp: async () => { opens += 1; if (opens === 1) throw new Error('closed'); return { on() {}, off() {}, send: async (m) => { if (m === 'Page.startScreencast' && opens === 2) throw new Error('nope'); }, detach: async () => {} }; },
        capture: async () => 'x', meta: () => ({ url: '', title: '' }), tag: () => ({ epoch: 0, paused: false }),
        screencast: {}, minIntervalMs: 200, retargetMs: 500, timers: clock.timers, now: clock.now,
    });
    const got = [];
    stream.subscribe((f) => got.push(f.image));
    await flush(); await flush();
    await clock.advance(500);
    await clock.advance(500);
    assert.equal(opens, 3);
    assert.deepEqual(got, ['x']);
});

test('나중에 붙은 구독자는 가장 최근 화면을 바로 받는다', async () => {
    const s = setup();
    s.stream.subscribe(() => {});
    await flush(); await flush();
    const late = [];
    s.stream.subscribe((f) => late.push(f.image));
    assert.deepEqual(late, ['shot']);
});

test('느린 받는 쪽에는 drain 까지 가장 최근 프레임 하나만 남기고, 프레임이 아닌 줄은 버리지 않는다', () => {
    const out = new EventEmitter();
    const written = [];
    let ready = true;
    out.write = (chunk) => { written.push(JSON.parse(chunk)); return ready; };
    const w = createNdjsonWriter(out);
    w.write({ type: 'hello' });
    ready = false;
    w.write({ type: 'frame', image: '1' });
    assert.equal(w.blocked, true);
    w.write({ type: 'frame', image: '2' });
    w.write({ type: 'ping' });
    w.write({ type: 'frame', image: '3' });
    assert.deepEqual(written.map((x) => x.image ?? x.type), ['hello', '1']);
    ready = true;
    out.emit('drain');
    assert.deepEqual(written.map((x) => x.image ?? x.type), ['hello', '1', 'ping', '3']);
    w.close();
    w.write({ type: 'frame', image: '4' });
    assert.equal(written.length, 4);
});
