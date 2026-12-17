/**
 * browser-actions 테스트 — 액션별 status 판정(trial·본 클릭·press·crash)과 호출 단위 실행(인계로 멈춤·단계 표기).
 * 브라우저 없이 가짜 page 로 돈다. 실제 chromium 시험은 browser-daemon.live.test.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActionRunner, runActions, screenshotName } from './browser-actions.mjs';

function fakePage(overrides = {}) {
    return {
        url: () => 'https://example.test/',
        click: async () => {},
        fill: async () => {},
        keyboard: { press: async () => {} },
        locator: () => ({ first: () => ({ evaluate: async () => 'v', innerHTML: async () => '<b>v</b>' }) }),
        getByRole: () => ({ nth: () => ({ click: async () => {}, fill: async () => {}, evaluate: async () => 'v' }) }),
        evaluate: async () => 'body',
        waitForTimeout: async () => {},
        ...overrides,
    };
}

function runner(page, extra = {}) {
    const dialogs = [];
    return createActionRunner({
        page: () => page, allowlist: null, timeout: 1000, denied: [], viaProxy: false, blankPageError: 'blank',
        dialogPolicy: { set() {}, drain: () => dialogs.splice(0) },
        saveScreenshot: async (_p, name) => ({ path: name }),
        ...extra,
    });
}

test('클릭은 trial 에서 실패하면 failed, 본 클릭에서 실패하면 unknown', async () => {
    const missing = fakePage({ click: async (_s, o) => { throw new Error(o.trial ? '요소 없음' : 'x'); } });
    const r1 = await runner(missing)({ type: 'click', selector: '#nope' }, 0);
    assert.equal(r1.status, 'failed');
    const lost = fakePage({ click: async (_s, o) => { if (!o.trial) throw new Error('응답 없음'); } });
    const r2 = await runner(lost)({ type: 'click', selector: '#go' }, 0);
    assert.equal(r2.status, 'unknown');
    const ok = await runner(fakePage())({ type: 'click', selector: '#go' }, 0);
    assert.deepEqual([ok.ok, ok.status], [true, 'done']);
});

test('press 오류는 unknown, fill·읽기·이동 오류는 failed', async () => {
    const broken = fakePage({
        keyboard: { press: async () => { throw new Error('x'); } },
        fill: async () => { throw new Error('x'); },
        evaluate: async () => { throw new Error('x'); },
    });
    const run = runner(broken);
    assert.equal((await run({ type: 'press', key: 'Enter' }, 0)).status, 'unknown');
    assert.equal((await run({ type: 'fill', selector: '#a', text: 'b' }, 1)).status, 'failed');
    assert.equal((await run({ type: 'extractText' }, 2)).status, 'failed');
    assert.equal((await run({ type: 'goto', url: 'file:///etc/passwd' }, 3)).status, 'failed');
    assert.equal((await run({ type: 'nope' }, 4)).status, 'failed');
});

test('알 수 없는 키 이름은 누르기 전에 거절해 failed — 조합키의 뒤 토큰이 틀려도 앞 키를 누르지 않는다', async () => {
    const pressed = [];
    const page = fakePage({ keyboard: { press: async (k) => { pressed.push(k); } } });
    const run = runner(page);
    for (const key of ['Ctrl+a', 'Control+enterr', 'ㄱ', 'Return', '', 'Shift+tab']) {
        const r = await run({ type: 'press', key }, 0);
        assert.equal(r.status, 'failed', key);
        assert.match(r.error, /알 수 없는 키 이름/);
    }
    assert.deepEqual(pressed, []);
    for (const key of ['Enter', 'Tab', 'Control+a', 'Shift+Tab', 'ControlOrMeta+KeyC', 'Control++', 'a', ' ', 'F5', 'Numpad3', 'ArrowDown']) {
        assert.equal((await run({ type: 'press', key }, 0)).status, 'done', key);
    }
    assert.equal(pressed.length, 11);
});

test('hangGuard: 상한 + 여유를 넘긴 액션은 끊고(쓰기는 unknown, 읽기는 failed) 그 탭을 버린다', { timeout: 5000 }, async () => {
    const never = () => new Promise(() => {});
    const page = fakePage({ evaluate: never, keyboard: { press: never }, locator: () => ({ first: () => ({ evaluate: never }) }) });
    const hung = [];
    const run = runner(page, { timeout: 100, hangGuard: { marginMs: 50, onHang: async (p) => { hung.push(p); } } });
    const t0 = Date.now();
    const read = await run({ type: 'extractText' }, 0);
    assert.deepEqual([read.status, read.pageHung], ['failed', true]);
    assert.ok(Date.now() - t0 < 1000);
    const press = await run({ type: 'press', key: 'Enter' }, 1);
    assert.deepEqual([press.status, press.pageHung], ['unknown', true]);
    const fill = await run({ type: 'extractText', selector: '#a' }, 2);
    assert.equal(fill.status, 'failed');
    assert.deepEqual(hung, [page, page, page]);
    // 상한 안에 끝나는 액션은 건드리지 않는다 — wait 는 기다리는 시간만큼 상한을 늘린다
    const slow = fakePage({ waitForTimeout: (ms) => new Promise((r) => setTimeout(r, ms)) });
    const ok = await runner(slow, { timeout: 100, hangGuard: { marginMs: 50, onHang: async () => { hung.push('x'); } } })({ type: 'wait', ms: 300 }, 0);
    assert.equal(ok.status, 'done');
    assert.equal(hung.length, 3);
});

// 끝나지 않는 액션을 기다리면 멈추지 말고 실패해야 한다
test('진행 중에 탭이 죽으면 쓰기는 unknown, 읽기는 failed — 끝나지 않는 액션을 기다리지 않는다', { timeout: 5000 }, async () => {
    const never = () => new Promise(() => {});
    const page = fakePage({ fill: never, evaluate: never });
    let crash;
    const watchCrash = () => {
        let fire;
        const crashed = new Promise((_, reject) => { fire = () => reject(new Error('crash')); });
        crashed.catch(() => {});
        crash = fire;
        let dead = false;
        return { crashed, isCrashed: () => dead, dispose() {}, kill: () => { dead = true; fire(); } };
    };
    const watches = [];
    const run = runner(page, { watchCrash: (p) => { const w = watchCrash(p); watches.push(w); return w; } });
    const fill = run({ type: 'fill', selector: '#a', text: 'b' }, 0);
    await new Promise((r) => setImmediate(r));
    watches[0].kill();
    const r1 = await fill;
    assert.deepEqual([r1.status, r1.pageCrashed], ['unknown', true]);
    const read = run({ type: 'extractText' }, 1);
    await new Promise((r) => setImmediate(r));
    watches[1].kill();
    assert.equal((await read).status, 'failed');
    assert.ok(crash);
});

test('빈 페이지의 페이지 액션은 실행하지 않고 failed', async () => {
    const r = await runner(fakePage({ url: () => 'about:blank' }))({ type: 'click', selector: '#a' }, 0);
    assert.deepEqual([r.status, r.error], ['failed', 'blank']);
});

test('인계로 멈추면 진행 중 액션은 끝내고 if·repeat 안팎의 남은 단계를 실행하지 않음으로 남긴다', async () => {
    let stop = false;
    const seen = [];
    const runSimple = async (a, i, step) => {
        seen.push(step ?? String(i));
        if (a.id === 'stop-here') stop = true;
        return { i, type: a.type, ok: true, status: 'done' };
    };
    const actions = [
        { type: 'wait', id: 'a' },
        { type: 'if', cond: { exists: '#x' }, then: [{ type: 'wait' }, { type: 'wait', id: 'stop-here' }, { type: 'click', selector: '#b' }] },
        { type: 'repeat', times: 3, actions: [{ type: 'wait' }] },
        { type: 'click', selector: '#c' },
    ];
    const run = await runActions(actions, { runSimple, evalCond: async () => true, shouldStop: () => (stop ? 'user_takeover' : null) });
    assert.deepEqual(seen, ['0', '1.then.0', '1.then.1']);
    assert.equal(run.interrupted, 'user_takeover');
    assert.deepEqual(run.notRun, ['1.then.2', '2', '3']);
    const control = run.results.find((r) => r.type === 'if');
    assert.deepEqual([control.status, control.ok, control.interrupted], ['done', false, true]);
});

test('반복 회차 사이에서 멈추면 그 반복은 interrupted 로 끝나고 나머지는 실행하지 않음', async () => {
    let rounds = 0;
    const runSimple = async (a, i, step) => { rounds++; return { i, type: a.type, ok: true, status: 'done', step }; };
    const run = await runActions([{ type: 'repeat', times: 5, actions: [{ type: 'wait' }] }, { type: 'wait' }], {
        runSimple, evalCond: async () => true, shouldStop: () => (rounds >= 2 ? 'user_takeover' : null),
    });
    const repeat = run.results[0];
    assert.deepEqual([repeat.rounds, repeat.stoppedBy, repeat.status], [2, 'interrupted', 'done']);
    assert.deepEqual(run.notRun, ['1']);
    assert.equal(run.interrupted, 'user_takeover');
});

test('마지막 항목인 반복이 회차 사이에서 멈춰 notRun 이 비어도 멈춘 것은 알린다', async () => {
    let rounds = 0;
    const runSimple = async (a, i, step) => { rounds++; return { i, type: a.type, ok: true, status: 'done', step }; };
    const run = await runActions([{ type: 'repeat', times: 5, actions: [{ type: 'wait' }] }], {
        runSimple, evalCond: async () => true, shouldStop: () => (rounds >= 2 ? 'user_takeover' : null),
    });
    assert.deepEqual(run.notRun, []);
    assert.equal(run.interrupted, 'user_takeover');
    assert.deepEqual([run.results[0].rounds, run.results[0].stoppedBy], [2, 'interrupted']);
    // 멈출 일이 없으면 interrupted 는 없다
    const whole = await runActions([{ type: 'wait' }], { runSimple, evalCond: async () => true, shouldStop: () => null });
    assert.equal(whole.interrupted, null);
});

test('안쪽 결과 불명은 제어 액션까지 올라가고, 실행 흐름이 던져도 실행한 결과는 남는다', async () => {
    const run = await runActions([{ type: 'if', cond: { exists: '#x' }, then: [{ type: 'click', selector: '#a' }] }], {
        runSimple: async (a, i, step) => ({ i, type: a.type, ok: false, status: 'unknown', step }),
        evalCond: async () => true,
    });
    assert.equal(run.results[0].status, 'unknown');
    assert.equal(run.interrupted, null);
    const thrown = await runActions([{ type: 'click', selector: '#a' }, { type: 'wait' }], {
        runSimple: async (a, i) => { if (i === 1) throw new Error('데몬 내부 오류'); return { i, type: a.type, ok: true, status: 'done' }; },
        evalCond: async () => true,
    });
    assert.deepEqual(thrown.results.map((r) => r.status), ['done', 'failed']);
});

test('스크린샷 이름 규칙은 러너와 같다', () => {
    assert.equal(screenshotName('/workspace/a b.png', 0), 'a_b.png');
    assert.equal(screenshotName('', '2.then.0'), 'screenshot-2.then.0.png');
});
