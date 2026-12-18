/**
 * browser-daemon-core — 공유 샌드박스 브라우저 데몬의 명령 처리(브라우저와 무관한 부분).
 *
 * 소유 번호·세대 검사, 명령 직렬화, 호출 접수·결과 보관, 인계(pause·resume)를 맡는다. 브라우저 조작은 adapter 가 한다
 * (browser-daemon.mjs 는 Playwright 로, 시험은 가짜로). 규격: 공유 샌드박스 브라우저 1단계 규격 6절.
 *
 *  - 모든 명령: protocol 이 다르면 거절, 더 낮은 ownerGeneration 은 stale_owner, 더 높으면 받아들인다(새 서버가 소유).
 *  - 세대(epoch) 검사는 상태를 바꾸는 명령에만 — 인계 뒤에도 앞 세대 호출의 result·ack·cancel 은 받아야 한다.
 *    예외로 observe(에이전트의 화면 읽기)는 지난 세대와 멈춤(사용자 제어) 중에 거절한다 — 사용자가 조작하는 화면을 넘기지 않는다.
 *  - result·ping·shot 말고는 하나씩 처리하고, 세대 검사도 차례가 왔을 때 한다. run 의 접수와 세대 올리기가 같은
 *    차례 안에서 끝나므로, 세대가 오른 뒤의 missing 은 확정이다.
 *  - 실행은 접수 순서대로 하나씩. 세대가 오르면(인계) 진행 중 액션이 끝난 뒤 멈추고 남은 것은 실행하지 않음으로 남긴다.
 */
import { randomUUID } from 'node:crypto';

export const BROWSER_DAEMON_PROTOCOL = 1;
/** 세대를 검사하는 명령(상태를 바꾼다) */
export const STATE_OPS = new Set(['init', 'run', 'pause', 'resume', 'reset', 'input']);
/** 차례를 기다리지 않는 명령 */
export const UNSERIALIZED_OPS = new Set(['result', 'ping', 'shot']);
const ALL_OPS = new Set([...STATE_OPS, ...UNSERIALIZED_OPS, 'ack', 'cancel', 'observe', 'state', 'close']);
const ID_MAX = 200;

const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= ID_MAX;
const errorText = (e) => String((e && e.message) || e).slice(0, 500);
/** adapter 가 시간 상한으로 끊은 오류는 <op>_timeout 으로 답한다(멈춘 페이지) */
const failCode = (op, e) => (e && e.timedOut ? `${op}_timeout` : `${op}_failed`);

function createSignal() {
    let waiters = [];
    return {
        notify() {
            const list = waiters;
            waiters = [];
            for (const wake of list) wake();
        },
        /** 다음 notify 또는 ms 가 지날 때까지 */
        wait(ms) {
            return new Promise((resolve) => {
                const timer = ms === undefined ? null : setTimeout(resolve, Math.max(0, ms));
                waiters.push(() => { if (timer) clearTimeout(timer); resolve(); });
            });
        },
    };
}

/**
 * adapter: { init({storageState,url}), reset({storageState}), executeCall(call, {shouldStop}), input(op), releaseHeld(),
 *            shot(), observe(), state(), status() → {browserAlive,tabs}, close() }
 */
export function createDaemonCore({
    adapter,
    instanceId: firstInstance = randomUUID(),
    newInstanceId = randomUUID,
    resultWaitMaxMs = 15000,
    pauseWaitMaxMs = 15000,
    keepResultsMax = 200,
    tombstoneMax = 5000,
    onActivity = () => {},
    onClose = () => {},
}) {
    let instanceId = firstInstance;
    let epoch = 0;
    let owner = 0n;
    let paused = false;
    let initialized = false;
    let closing = false;
    let busy = null;
    const calls = new Map();
    const queue = [];
    // ack 뒤에도 같은 callId 의 늦은 run 을 다시 실행하지 않도록 해시만 남긴다
    const tombstones = new Map();
    const signal = createSignal();
    let serial = Promise.resolve();
    let looping = false;

    const reply = (body) => ({ ...body, instanceId, epoch, ownerGeneration: String(owner) });
    const ok = (body = {}) => reply({ ok: true, ...body });
    const fail = (error, extra = {}) => reply({ ok: false, error, ...extra });

    function checkFence(cmd) {
        if (cmd.protocol !== BROWSER_DAEMON_PROTOCOL) return fail('protocol_mismatch', { protocol: BROWSER_DAEMON_PROTOCOL });
        let gen;
        try { gen = BigInt(String(cmd.ownerGeneration)); } catch { return fail('bad_request'); }
        if (gen < 0n) return fail('bad_request');
        if (gen < owner) return fail('stale_owner');
        if (STATE_OPS.has(cmd.op)) {
            if (!Number.isSafeInteger(cmd.epoch) || cmd.epoch < 0) return fail('bad_request');
            if (cmd.epoch < epoch) return fail('stale_epoch');
        }
        owner = gen;
        return null;
    }

    function tombstone(callId, specHash) {
        tombstones.set(callId, specHash);
        while (tombstones.size > tombstoneMax) tombstones.delete(tombstones.keys().next().value);
    }

    async function waitUntil(cond, ms) {
        const deadline = Date.now() + ms;
        while (!cond()) {
            const left = deadline - Date.now();
            if (left <= 0) return false;
            await signal.wait(left);
        }
        return true;
    }

    function stopReason(call) {
        if (call.cancelled) return 'cancelled';
        if (call.instanceId !== instanceId || closing) return 'reset';
        if (call.epoch < epoch || paused) return 'user_takeover';
        return null;
    }

    function notRunResult(call, reason) {
        const actions = Array.isArray(call.actions) ? call.actions : [];
        const results = actions.map((a, i) => ({ i, type: a && typeof a === 'object' ? a.type : undefined, ok: false, status: 'not_run' }));
        // 사용자 조작 중일 수 있으므로 주소는 싣지 않는다
        return { ok: false, finalUrl: '', results, interrupted: reason, notRun: results.map((r) => String(r.i)) };
    }

    function finish(call, result) {
        call.state = 'done';
        call.result = result;
        // 결과를 너무 오래 쌓으면 가장 오래된 것부터 해시만 남긴다(다시 실행하지 않는 것이 결과보다 중요하다)
        const done = [...calls.values()].filter((c) => c.state === 'done');
        for (let k = 0; done.length - k > keepResultsMax; k++) {
            calls.delete(done[k].callId);
            tombstone(done[k].callId, done[k].specHash);
        }
        signal.notify();
    }

    async function loop() {
        if (looping) return;
        looping = true;
        try {
            while (queue.length) {
                const call = queue[0];
                // 같은 세대로 접수된 호출은 일시 정지가 풀리기를 기다린다(돌려주기의 resume 이 run 보다 늦게 닿을 수 있다)
                while (paused && call.epoch === epoch && !call.cancelled && !closing && call.instanceId === instanceId) {
                    await signal.wait();
                }
                queue.shift();
                if (call.instanceId !== instanceId) continue;
                const before = stopReason(call);
                if (before) { finish(call, notRunResult(call, before)); continue; }
                busy = call;
                call.state = 'running';
                let result;
                try {
                    result = await adapter.executeCall(call, { shouldStop: () => stopReason(call) });
                } catch (e) {
                    // 어디까지 실행했는지 모른다 — 빈 results 를 "아무 일도 없었음"으로 읽지 않게 aborted 로 표시한다
                    result = { ok: false, finalUrl: '', results: [], aborted: true, error: `데몬 실행 오류: ${errorText(e)}` };
                } finally {
                    busy = null;
                    signal.notify();
                }
                // reset 으로 버린 호출은 되살리지 않는다
                if (call.instanceId === instanceId) finish(call, result);
            }
        } finally {
            looping = false;
        }
    }

    const handlers = {
        async ping() {
            return { reply: ok({ initialized, paused, busy: !!busy, ...(await adapter.status()) }) };
        },
        async init(cmd) {
            if (closing) return { reply: fail('closing') };
            epoch = cmd.epoch;
            if (initialized) return { reply: ok({ already: true }) };
            try {
                const out = await adapter.init({ storageState: cmd.storageState, url: cmd.url });
                initialized = true;
                return { reply: ok(out ?? {}) };
            } catch (e) {
                return { reply: fail('init_failed', { message: errorText(e) }) };
            }
        },
        async run(cmd) {
            if (!initialized) return { reply: fail('not_initialized') };
            if (closing) return { reply: fail('closing') };
            if (!isId(cmd.callId) || !isId(cmd.specHash) || !Array.isArray(cmd.actions)) return { reply: fail('bad_request') };
            const prev = calls.get(cmd.callId)?.specHash ?? tombstones.get(cmd.callId);
            if (prev !== undefined) {
                return { reply: prev === cmd.specHash ? ok({ accepted: true, duplicate: true }) : fail('hash_mismatch') };
            }
            epoch = cmd.epoch;
            const call = {
                callId: cmd.callId, specHash: cmd.specHash, epoch: cmd.epoch, instanceId,
                actions: cmd.actions, allowlist: cmd.allowlist, timeoutMs: cmd.timeoutMs,
                state: 'queued', result: undefined, cancelled: false,
            };
            calls.set(call.callId, call);
            queue.push(call);
            signal.notify();
            void loop();
            return { reply: ok({ accepted: true }) };
        },
        async result(cmd) {
            if (!isId(cmd.callId)) return { reply: fail('bad_request') };
            const call = calls.get(cmd.callId);
            if (!call) {
                return { reply: ok(tombstones.has(cmd.callId) ? { state: 'done', acked: true } : { state: 'missing' }) };
            }
            const waitMs = Math.min(Math.max(Number(cmd.waitMs) || 0, 0), resultWaitMaxMs);
            if (call.state !== 'done') await waitUntil(() => call.state === 'done' || calls.get(call.callId) !== call, waitMs);
            if (calls.get(call.callId) !== call) return { reply: ok({ state: 'missing' }) };
            return {
                reply: call.state === 'done'
                    ? ok({ state: 'done', specHash: call.specHash, result: call.result })
                    : ok({ state: 'running', specHash: call.specHash }),
            };
        },
        async ack(cmd) {
            if (!isId(cmd.callId)) return { reply: fail('bad_request') };
            const call = calls.get(cmd.callId);
            if (!call) return { reply: ok({ acked: tombstones.has(cmd.callId) }) };
            if (call.state !== 'done') return { reply: ok({ acked: false, state: call.state }) };
            calls.delete(call.callId);
            tombstone(call.callId, call.specHash);
            return { reply: ok({ acked: true }) };
        },
        async cancel(cmd) {
            if (!isId(cmd.callId)) return { reply: fail('bad_request') };
            const call = calls.get(cmd.callId);
            if (!call) return { reply: ok({ state: 'missing' }) };
            if (call.state !== 'done') { call.cancelled = true; signal.notify(); }
            return { reply: ok({ state: call.state }) };
        },
        async pause(cmd) {
            epoch = cmd.epoch;
            paused = true;
            signal.notify();
            const waitMs = Math.min(Math.max(Number(cmd.waitMs) || 0, 0), pauseWaitMaxMs);
            // 진행 중 액션을 기다리는 동안 다른 명령(인계 취소의 resume 등)을 막지 않는다
            return { after: async () => ok({ idle: await waitUntil(() => !busy, waitMs) }) };
        },
        async resume(cmd) {
            epoch = cmd.epoch;
            // 눌린 키·마우스를 놓은 뒤에 에이전트로 돌린다. 놓지 못해도(멈춘 탭은 adapter 가 버린다) 돌려주기는 막지 않는다
            const out = await adapter.releaseHeld().catch(() => ({ released: false }));
            paused = false;
            signal.notify();
            return { reply: ok({ released: out?.released !== false }) };
        },
        async reset(cmd) {
            if (closing) return { reply: fail('closing') };
            epoch = cmd.epoch;
            // 새 context — 이전 결과는 없다(instanceId 가 바뀐다). 진행 중 액션은 context 가 닫히며 끝난다.
            instanceId = newInstanceId();
            for (const call of calls.values()) tombstone(call.callId, call.specHash);
            calls.clear();
            queue.length = 0;
            signal.notify();
            try {
                const out = await adapter.reset({ storageState: cmd.storageState });
                initialized = true;
                return { reply: ok(out ?? {}) };
            } catch (e) {
                initialized = false;
                return { reply: fail('reset_failed', { message: errorText(e) }) };
            }
        },
        async input(cmd) {
            if (cmd.epoch > epoch || !paused) return { reply: fail('not_paused') };
            if (busy) return { reply: fail('busy') };
            if (!initialized) return { reply: fail('not_initialized') };
            // 서버가 응답을 기다리는 남은 시간 — 넘기면 서버는 이미 실패로 답했으므로 그 뒤에 실행하지 않는다(받은 시점부터 잰다)
            const budgetMs = Number(cmd.budgetMs);
            if (cmd.budgetMs !== undefined && !(budgetMs > 0)) return { reply: fail('input_expired') };
            try {
                return { reply: ok((await adapter.input(cmd.input, cmd.budgetMs === undefined ? {} : { budgetMs })) ?? {}) };
            } catch (e) {
                return { reply: fail(failCode('input', e), { message: errorText(e) }) };
            }
        },
        async shot() {
            if (!initialized) return { reply: fail('not_initialized') };
            try { return { reply: ok(await adapter.shot()) }; } catch (e) { return { reply: fail(failCode('shot', e), { message: errorText(e) }) }; }
        },
        async observe(cmd) {
            // 에이전트가 화면을 읽는 명령 — 넘겨받은 뒤(멈춤)나 지난 세대에서 보낸 조회는 사용자가 조작 중인 화면을 읽게 되므로 거절한다
            if (paused) return { reply: fail('user_control') };
            if (!Number.isSafeInteger(cmd.epoch) || cmd.epoch < epoch) return { reply: fail('stale_epoch') };
            if (!initialized) return { reply: fail('not_initialized') };
            try { return { reply: ok({ screen: await adapter.observe() }) }; } catch (e) { return { reply: fail(failCode('observe', e), { message: errorText(e) }) }; }
        },
        async state() {
            if (!initialized) return { reply: fail('not_initialized') };
            try { return { reply: ok({ storageState: await adapter.state() }) }; } catch (e) { return { reply: fail(failCode('state', e), { message: errorText(e) }) }; }
        },
        async close() {
            closing = true;
            signal.notify();
            setTimeout(() => { void onClose(); }, 50);
            return { reply: ok({}) };
        },
    };

    async function dispatch(cmd) {
        const rejected = checkFence(cmd);
        if (rejected) return { reply: rejected };
        return handlers[cmd.op](cmd);
    }

    /** 명령 하나를 처리해 응답을 돌려준다. 던지지 않는다. */
    async function handle(cmd) {
        onActivity();
        if (!cmd || typeof cmd !== 'object' || typeof cmd.op !== 'string' || !ALL_OPS.has(cmd.op)) return fail('unknown_op');
        try {
            let out;
            if (UNSERIALIZED_OPS.has(cmd.op)) {
                out = await dispatch(cmd);
            } else {
                const turn = serial.then(() => dispatch(cmd));
                serial = turn.then(() => {}, () => {});
                out = await turn;
            }
            return out.after ? await out.after() : out.reply;
        } catch (e) {
            return fail('internal', { message: errorText(e) });
        }
    }

    return { handle, snapshot: () => ({ instanceId, epoch, owner: String(owner), paused, busy: !!busy, initialized }) };
}
