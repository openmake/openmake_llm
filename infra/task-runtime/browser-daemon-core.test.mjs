/**
 * browser-daemon-core 테스트 — 소유 번호·세대 거절, 중복 run, 해시 불일치, 인계(pause) 중 입력 거절, 재설정·취소.
 * 브라우저 대신 액션을 하나씩 풀어 주는 가짜 adapter 로 돈다(실행 순서는 실제 runActions).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BROWSER_DAEMON_PROTOCOL, createDaemonCore } from './browser-daemon-core.mjs';
import { runActions } from './browser-actions.mjs';

/** 액션마다 release() 를 기다리는 가짜 브라우저 */
function setup() {
    const gates = [];
    const executed = [];
    const inputs = [];
    const inputOpts = [];
    let instance = 0;
    const adapter = {
        init: async () => ({ stateRestored: false }),
        reset: async () => ({ stateRestored: false }),
        releaseHeld: async () => {},
        input: async (op, opts) => { inputs.push(op); inputOpts.push(opts); return {}; },
        shot: async () => ({ image: '', url: '', title: '' }),
        observe: async () => ({ url: 'u', title: 't', elements: [] }),
        state: async () => ({ cookies: [] }),
        status: async () => ({ browserAlive: true, tabs: 1 }),
        executeCall: async (call, { shouldStop }) => {
            executed.push(call.callId);
            const run = await runActions(call.actions, {
                shouldStop,
                evalCond: async () => true,
                runSimple: async (a, i, step) => {
                    await new Promise((resolve) => gates.push(resolve));
                    return { i, type: a.type, ok: true, status: 'done', ...(step ? { step } : {}) };
                },
            });
            return { ok: !run.interrupted, finalUrl: 'https://example.test/', results: run.results, ...(run.interrupted ? { interrupted: run.interrupted, notRun: run.notRun } : {}) };
        },
    };
    const core = createDaemonCore({ adapter, instanceId: 'i0', newInstanceId: () => `i${++instance}`, resultWaitMaxMs: 2000 });
    const send = (op, body = {}, fence = {}) =>
        core.handle({ protocol: BROWSER_DAEMON_PROTOCOL, ownerGeneration: '1', epoch: 1, op, ...fence, ...body });
    const release = async () => {
        for (let k = 0; k < 50 && !gates.length; k++) await new Promise((r) => setTimeout(r, 2));
        gates.shift()?.();
    };
    return { core, send, release, executed, inputs, inputOpts };
}

const actions = [{ type: 'click', selector: '#a' }, { type: 'wait' }, { type: 'wait' }];

test('낮은 소유 번호는 모든 명령에서, 다른 protocol 은 처음부터 거절한다', async () => {
    const { send } = setup();
    assert.equal((await send('ping', {}, { ownerGeneration: '3' })).ok, true);
    for (const op of ['ping', 'result', 'ack', 'shot', 'init']) {
        assert.equal((await send(op, { callId: 'c' }, { ownerGeneration: '2' })).error, 'stale_owner', op);
    }
    assert.equal((await send('ping', {}, { ownerGeneration: '3', protocol: 2 })).error, 'protocol_mismatch');
    assert.equal((await send('ping', {}, { ownerGeneration: 'x' })).error, 'bad_request');
});

test('세대 검사는 상태를 바꾸는 명령에만 — 인계 뒤에도 앞 세대 호출의 결과를 받는다', async () => {
    const { send, release } = setup();
    await send('init');
    assert.equal((await send('run', { callId: 'a', specHash: 'h', actions: [{ type: 'wait' }] })).accepted, true);
    await release();
    await send('pause', { waitMs: 500 }, { epoch: 2 });
    for (const op of ['run', 'resume', 'reset', 'input', 'init', 'pause']) {
        const r = await send(op, { callId: 'late', specHash: 'h', actions: [] }, { epoch: 1 });
        assert.equal(r.error, 'stale_epoch', op);
    }
    const result = await send('result', { callId: 'a', waitMs: 500 }, { epoch: 1 });
    assert.equal(result.state, 'done');
    assert.equal((await send('ack', { callId: 'a' }, { epoch: 1 })).acked, true);
    assert.equal((await send('cancel', { callId: 'a' }, { epoch: 1 })).ok, true);
    // 세대가 오른 뒤의 missing 은 응답의 세대로 확정할 수 있다
    assert.deepEqual(await send('result', { callId: 'late' }, { epoch: 1 }).then((r) => [r.state, r.epoch]), ['missing', 2]);
});

test('같은 callId 는 같은 해시면 다시 실행하지 않고, 다른 해시는 거절한다 — ack 뒤에도', async () => {
    const { send, release, executed } = setup();
    await send('init');
    assert.equal((await send('run', { callId: 'c1', specHash: 'h1', actions: [{ type: 'wait' }] })).duplicate, undefined);
    assert.equal((await send('run', { callId: 'c1', specHash: 'h1', actions: [{ type: 'wait' }] })).duplicate, true);
    assert.equal((await send('run', { callId: 'c1', specHash: 'h2', actions: [{ type: 'wait' }] })).error, 'hash_mismatch');
    await release();
    assert.equal((await send('result', { callId: 'c1', waitMs: 500 })).state, 'done');
    await send('ack', { callId: 'c1' });
    assert.equal((await send('run', { callId: 'c1', specHash: 'h1', actions: [{ type: 'wait' }] })).duplicate, true);
    assert.equal((await send('run', { callId: 'c1', specHash: 'h2', actions: [] })).error, 'hash_mismatch');
    assert.deepEqual(await send('result', { callId: 'c1' }).then((r) => [r.state, r.acked]), ['done', true]);
    assert.deepEqual(executed, ['c1']);
});

test('에이전트의 화면 읽기(observe)는 넘겨받은 동안과 지난 세대에서 거절한다 — 돌려받은 세대에서만 화면을 준다', async () => {
    const { send } = setup();
    await send('init');
    assert.equal((await send('observe')).ok, true);
    // 인계(멈춤) — 앞 세대에서 출발해 늦게 닿은 조회도, 새 세대의 조회도 사용자가 조작 중인 화면을 주지 않는다
    await send('pause', { waitMs: 500 }, { epoch: 2 });
    for (const epoch of [1, 2]) {
        const r = await send('observe', {}, { epoch });
        assert.equal(r.ok, false, `epoch ${epoch}`);
        assert.equal(r.screen, undefined);
        assert.equal(r.error, 'user_control');
    }
    // 돌려받은 뒤 — 지난 세대의 조회는 여전히 거절, 지금 세대만 받는다
    await send('resume', {}, { epoch: 2 });
    assert.equal((await send('observe', {}, { epoch: 1 })).error, 'stale_epoch');
    assert.equal((await send('observe', { epoch: undefined })).error, 'stale_epoch');
    const now = await send('observe', {}, { epoch: 2 });
    assert.equal(now.ok, true);
    assert.equal(now.screen.url, 'u');
});

test('인계는 진행 중 액션이 끝난 뒤 넘어가고, 그 전에는 입력을 받지 않는다', async () => {
    const { send, release, inputs } = setup();
    await send('init');
    await send('run', { callId: 'c', specHash: 'h', actions });
    assert.equal((await send('input', { input: { op: 'type', text: 'x' } })).error, 'not_paused');
    assert.equal((await send('pause', { waitMs: 0 }, { epoch: 2 })).idle, false);
    assert.equal((await send('input', { input: { op: 'type', text: 'x' } }, { epoch: 2 })).error, 'busy');
    await release();
    assert.equal((await send('pause', { waitMs: 500 }, { epoch: 2 })).idle, true);
    const { result } = await send('result', { callId: 'c', waitMs: 500 }, { epoch: 1 });
    assert.deepEqual(result.results.map((r) => r.status), ['done', 'not_run', 'not_run']);
    assert.deepEqual([result.interrupted, result.notRun], ['user_takeover', ['1', '2']]);
    assert.equal((await send('input', { input: { op: 'type', text: 'x' } }, { epoch: 3 })).error, 'not_paused');
    assert.equal((await send('input', { input: { op: 'type', text: '한글' } }, { epoch: 2 })).ok, true);
    assert.deepEqual(inputs, [{ op: 'type', text: '한글' }]);
});

test('인계 전에 접수됐지만 시작하지 않은 앞 세대 호출은 실행하지 않음으로 끝난다', async () => {
    const { send, release, executed } = setup();
    await send('init');
    await send('run', { callId: 'first', specHash: 'h', actions: [{ type: 'wait' }] });
    await send('run', { callId: 'queued', specHash: 'h', actions: [{ type: 'wait' }, { type: 'wait' }] });
    await send('pause', { waitMs: 0 }, { epoch: 2 });
    await release();
    const queued = await send('result', { callId: 'queued', waitMs: 500 });
    assert.deepEqual([queued.state, queued.result.finalUrl, queued.result.notRun], ['done', '', ['0', '1']]);
    assert.deepEqual(executed, ['first']);
});

test('돌려주기의 resume 보다 먼저 닿은 같은 세대의 run 은 resume 뒤에 실행한다', async () => {
    const { send, release, executed } = setup();
    await send('init');
    await send('pause', { waitMs: 0 }, { epoch: 2 });
    assert.equal((await send('run', { callId: 'next', specHash: 'h', actions: [{ type: 'wait' }] }, { epoch: 2 })).accepted, true);
    assert.equal((await send('result', { callId: 'next', waitMs: 30 }, { epoch: 2 })).state, 'running');
    assert.deepEqual(executed, []);
    await send('resume', {}, { epoch: 2 });
    await release();
    assert.equal((await send('result', { callId: 'next', waitMs: 500 })).result.ok, true);
});

test('재설정은 instance 를 바꾸고 이전 결과를 남기지 않으며, 다시 온 같은 id 를 실행하지 않는다', async () => {
    const { send, release, executed } = setup();
    await send('init');
    await send('run', { callId: 'old', specHash: 'h', actions });
    await send('pause', { waitMs: 0 }, { epoch: 2 });
    const reset = await send('reset', {}, { epoch: 2 });
    assert.equal(reset.instanceId, 'i1');
    await release();
    const r = await send('result', { callId: 'old', waitMs: 200 });
    assert.deepEqual([r.state, r.instanceId], ['done', 'i1']);
    assert.equal(r.result, undefined);
    await send('resume', {}, { epoch: 2 });
    assert.equal((await send('run', { callId: 'old', specHash: 'h', actions }, { epoch: 2 })).duplicate, true);
    assert.deepEqual(executed, ['old']);
});

test('취소는 남은 액션을 실행하지 않고, 실행 중 오류도 결과로 남긴다', async () => {
    const { send, release } = setup();
    await send('init');
    await send('run', { callId: 'c', specHash: 'h', actions });
    await send('cancel', { callId: 'c' });
    await release();
    const { result } = await send('result', { callId: 'c', waitMs: 500 });
    assert.deepEqual([result.interrupted, result.notRun], ['cancelled', ['1', '2']]);

    const broken = createDaemonCore({
        adapter: { init: async () => ({}), executeCall: async () => { throw new Error('boom'); }, status: async () => ({}) },
    });
    const at = { protocol: BROWSER_DAEMON_PROTOCOL, ownerGeneration: '1', epoch: 1 };
    await broken.handle({ ...at, op: 'init' });
    await broken.handle({ ...at, op: 'run', callId: 'x', specHash: 'h', actions: [{ type: 'wait' }] });
    const lost = await broken.handle({ ...at, op: 'result', callId: 'x', waitMs: 500 });
    assert.equal(lost.state, 'done');
    assert.match(lost.result.error, /boom/);
    // 빈 results 를 "아무 일도 없었음"으로 읽지 않게 한다
    assert.equal(lost.result.aborted, true);
});

test('초기화 전 run·입력과 알 수 없는 명령은 거절한다', async () => {
    const { send } = setup();
    assert.equal((await send('run', { callId: 'c', specHash: 'h', actions: [] })).error, 'not_initialized');
    assert.equal((await send('nope')).error, 'unknown_op');
    assert.equal((await send('run', { callId: '', specHash: 'h', actions: [] })).error, 'not_initialized');
    await send('init');
    assert.equal((await send('run', { callId: '', specHash: 'h', actions: [] })).error, 'bad_request');
    assert.equal((await send('init')).already, true);
});

test('멈춘 페이지: 시간 상한으로 끊긴 명령은 <op>_timeout, 키를 놓지 못해도 resume 은 돌려준다', async () => {
    const timedOut = () => Promise.reject(Object.assign(new Error('멈춤'), { timedOut: true }));
    const adapter = {
        init: async () => ({}), reset: async () => ({}), status: async () => ({ browserAlive: true, tabs: 1 }),
        executeCall: async () => ({ ok: true, finalUrl: '', results: [] }),
        input: timedOut, observe: timedOut, state: timedOut, shot: timedOut,
        releaseHeld: async () => ({ released: false }),
    };
    const core = createDaemonCore({ adapter, instanceId: 'i0' });
    const send = (op, body = {}) => core.handle({ protocol: BROWSER_DAEMON_PROTOCOL, ownerGeneration: '1', epoch: 1, op, ...body });
    await send('init');
    // observe 는 에이전트 제어 중에만 받는다(넘겨받은 동안은 user_control) — 멈추기 전에 확인한다
    assert.equal((await send('observe')).error, 'observe_timeout');
    await send('pause');
    assert.equal((await send('input', { input: { op: 'type', text: 'a' } })).error, 'input_timeout');
    for (const op of ['state', 'shot']) assert.equal((await send(op)).error, `${op}_timeout`, op);
    const resumed = await send('resume');
    assert.deepEqual([resumed.ok, resumed.released], [true, false]);
    assert.equal(core.snapshot().paused, false);
    // 그 밖의 오류는 종전대로 <op>_failed
    adapter.input = async () => { throw new Error('화면 밖 좌표'); };
    await send('pause');
    assert.equal((await send('input', { input: { op: 'click', x: -1, y: 0 } })).error, 'input_failed');
});

test('서버가 준 남은 응답 시간을 입력에 넘기고, 시간이 남지 않은 입력은 실행하지 않는다', async () => {
    const { send, inputs, inputOpts } = setup();
    await send('init');
    assert.equal((await send('pause', { waitMs: 0 }, { epoch: 2 })).idle, true);
    assert.equal((await send('input', { input: { op: 'click', x: 1, y: 1 }, budgetMs: 0 }, { epoch: 2 })).error, 'input_expired');
    assert.equal((await send('input', { input: { op: 'click', x: 1, y: 1 }, budgetMs: -5 }, { epoch: 2 })).error, 'input_expired');
    assert.equal(inputs.length, 0);
    assert.equal((await send('input', { input: { op: 'click', x: 1, y: 1 }, budgetMs: 1500 }, { epoch: 2 })).ok, true);
    assert.equal((await send('input', { input: { op: 'click', x: 2, y: 2 } }, { epoch: 2 })).ok, true);
    assert.deepEqual(inputOpts, [{ budgetMs: 1500 }, {}]);
});
