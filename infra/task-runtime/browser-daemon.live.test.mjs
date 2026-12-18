/**
 * browser-daemon 실증 시험 — 실제 chromium 을 띄운다. OMK_BROWSER_LIVE_TEST=1 일 때만 돈다(그 밖에는 건너뛴다).
 *
 * 이미지를 새로 굽지 않는다: openmake-task-runtime 이미지에 이 폴더의 .mjs 를 /opt/browser 에 읽기 전용으로 얹어
 * 데몬을 띄우고, 같은 컨테이너 안에 요청 수를 세는 시험 사이트(__fixtures__/browser-daemon-site.mjs)를 띄운다.
 * 명령은 서버와 같은 길(`docker exec -i … curl` 의 stdin)로 보낸다. 컨테이너 이름은 omk-test-browser-*, 끝나면 지운다.
 *
 *   OMK_BROWSER_LIVE_TEST=1 node --test infra/task-runtime/browser-daemon.live.test.mjs
 *   OMK_BROWSER_LIVE_CONTEXT(기본 colima-openmake) · OMK_BROWSER_LIVE_IMAGE(기본 openmake-task-runtime:local)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ENABLED = process.env.OMK_BROWSER_LIVE_TEST === '1';
const CONTEXT = process.env.OMK_BROWSER_LIVE_CONTEXT || 'colima-openmake';
const IMAGE = process.env.OMK_BROWSER_LIVE_IMAGE || 'openmake-task-runtime:local';
const NAME = `omk-test-browser-${randomBytes(4).toString('hex')}`;
const DIR = dirname(fileURLToPath(import.meta.url));
const MODULES = ['browser-daemon.mjs', 'browser-daemon-core.mjs', 'browser-actions.mjs', 'browser-flow.mjs', 'browser-frame-stream.mjs', 'guard-proxy.mjs', 'dialog-policy.mjs', 'field-value.mjs'];
const SITE = 'http://127.0.0.1:8090';
const PORT = 9334;
const ACTION_TIMEOUT_MS = 4000;
const HANG_MARGIN_MS = 1500;
const INPUT_TIMEOUT_MS = 2000;
const READ_TIMEOUT_MS = 3000;

function docker(args, input) {
    return new Promise((resolve) => {
        const child = spawn('docker', ['--context', CONTEXT, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
        child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
        child.on('close', (code) => resolve({ code, stdout, stderr }));
        child.stdin.on('error', () => {});
        child.stdin.end(input ?? '');
    });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let epoch = 1;
let owner = '1';

async function send(op, body = {}, fence = {}) {
    const payload = JSON.stringify({ protocol: 1, ownerGeneration: owner, epoch, op, ...body, ...fence });
    const r = await docker(['exec', '-i', NAME, 'curl', '-sS', '--noproxy', '*', '--max-time', '28',
        '-H', 'content-type: application/json', '--data-binary', '@-', `http://127.0.0.1:${PORT}/cmd`], payload);
    if (r.code !== 0) throw new Error(`데몬 전송 실패(${r.code}): ${r.stderr.trim()}`);
    return JSON.parse(r.stdout);
}

async function counts() {
    const r = await docker(['exec', NAME, 'curl', '-sS', '--noproxy', '*', `${SITE}/__count`]);
    return JSON.parse(r.stdout || '{}');
}

async function waitCount(path, atLeast, ms = 10000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        if (((await counts())[path] ?? 0) >= atLeast) return;
        await sleep(100);
    }
    throw new Error(`${path} 요청이 ${atLeast}번 오지 않았습니다`);
}

async function result(callId, ms = 60000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        const r = await send('result', { callId, waitMs: 10000 });
        if (r.state === 'done') return r.result;
        assert.equal(r.state, 'running', `${callId}: ${JSON.stringify(r)}`);
    }
    throw new Error(`${callId} 결과가 오지 않았습니다`);
}

let seq = 0;
async function start(actions, extra = {}) {
    const callId = `br_live_${++seq}`;
    const accepted = await send('run', { callId, specHash: `h${seq}`, actions, ...extra });
    assert.equal(accepted.accepted, true, JSON.stringify(accepted));
    return callId;
}
const call = async (actions, extra) => result(await start(actions, extra));
const statuses = (res) => res.results.map((r) => r.status);

/** 화면 흐름을 연다 — 서버와 같은 길(`docker exec -i -e OMK_EXEC_ID … curl -N … /stream`). 받은 줄을 모아 둔다 */
function openStream(execId) {
    const child = spawn('docker', ['--context', CONTEXT, 'exec', '-i', '-e', `OMK_EXEC_ID=${execId}`, NAME, 'curl', '-sS', '-N', '--noproxy', '*',
        '--max-time', '60', '-H', 'content-type: application/json', '--data-binary', '@-', `http://127.0.0.1:${PORT}/stream`], { stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = [];
    let buf = '';
    child.stdout.setEncoding('utf8').on('data', (d) => {
        buf += d;
        for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
            const line = buf.slice(0, i);
            buf = buf.slice(i + 1);
            if (line.trim()) lines.push(JSON.parse(line));
        }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ protocol: 1 }));
    const closed = new Promise((r) => child.on('close', r));
    // CLI 를 죽여도 컨테이너 안 curl 은 남는다 — 서버처럼 꼬리표로 찾아 끝낸다
    const stop = async () => {
        child.kill('SIGKILL');
        await docker(['exec', NAME, 'sh', '-c', `for p in /proc/[0-9]*; do if tr '\\0' '\\n' < "$p/environ" 2>/dev/null | grep -qx "OMK_EXEC_ID=${execId}"; then kill -9 "\${p#/proc/}"; fi; done; exit 0`]);
        await closed;
    };
    return { lines, closed, stop, frames: () => lines.filter((l) => l.type === 'frame') };
}
async function waitFor(fn, ms = 15000, what = '기다린 것') {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        const v = fn();
        if (v) return v;
        await sleep(100);
    }
    throw new Error(`${what}이(가) 오지 않았습니다`);
}

async function takeover() {
    epoch += 1;
    const paused = await send('pause', { waitMs: 15000 });
    assert.equal(paused.idle, true);
}
async function giveBack() { assert.equal((await send('resume')).ok, true); }

describe('공유 브라우저 데몬 실증(chromium)', { skip: !ENABLED && 'OMK_BROWSER_LIVE_TEST=1 일 때만' }, () => {
    before(async () => {
        if (!ENABLED) return;
        await docker(['rm', '-f', NAME]);
        const mounts = MODULES.flatMap((f) => ['-v', `${join(DIR, f)}:/opt/browser/${f}:ro`]);
        const run = await docker([
            'run', '-d', '--rm', '--init', '--name', NAME, '--network', 'bridge',
            '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '512',
            '--memory', '1g', '--memory-swap', '1g', '--cpus', '1.0', '--user', '1000:1000',
            '--read-only', '--tmpfs', '/tmp:rw,exec', '--tmpfs', '/run:rw', '-w', '/tmp',
            ...mounts, '-v', `${join(DIR, '__fixtures__/browser-daemon-site.mjs')}:/opt/omk-test/site.mjs:ro`,
            '-e', `OMK_DAEMON_PORT=${PORT}`, '-e', `OMK_ACTION_TIMEOUT_MS=${ACTION_TIMEOUT_MS}`,
            '-e', `OMK_HANG_MARGIN_MS=${HANG_MARGIN_MS}`, '-e', `OMK_INPUT_TIMEOUT_MS=${INPUT_TIMEOUT_MS}`, '-e', `OMK_READ_TIMEOUT_MS=${READ_TIMEOUT_MS}`,
            // 시험 사이트만 검사 프록시의 예외 — 8091(사설 주소 역할)과 데몬 포트는 막혀야 한다
            '-e', 'BROWSER_GUARD_ALLOWED_HOSTS=127.0.0.1:8090',
            IMAGE, 'node', '/opt/browser/browser-daemon.mjs',
        ]);
        assert.equal(run.code, 0, run.stderr);
        await docker(['exec', '-d', NAME, 'node', '/opt/omk-test/site.mjs']);
        let ready = false;
        for (let k = 0; k < 100 && !ready; k++) {
            const r = await send('ping').catch(() => null);
            const site = await docker(['exec', NAME, 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '--noproxy', '*', `${SITE}/__count`]);
            ready = !!r?.ok && site.stdout === '200';
            if (!ready) await sleep(200);
        }
        assert.ok(ready, '데몬 또는 시험 사이트가 뜨지 않았습니다');
        const seeded = { cookies: [{ name: 'pre', value: 'seeded', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] };
        const init = await send('init', { storageState: seeded });
        assert.deepEqual([init.ok, init.stateRestored], [true, true]);
    });

    after(async () => {
        if (!ENABLED) return;
        const logs = await docker(['logs', NAME]);
        if (process.env.OMK_BROWSER_LIVE_LOGS === '1') process.stderr.write(logs.stdout + logs.stderr);
        await docker(['rm', '-f', NAME]);
    });

    it('① 호출 사이에 폼 입력이 남는다', async () => {
        const fill = await call([{ type: 'goto', url: `${SITE}/form` }, { type: 'fill', selector: '#name', text: 'agent value' }]);
        assert.deepEqual(statuses(fill), ['done', 'done']);
        const read = await call([{ type: 'extractText', selector: '#name' }]);
        assert.equal(read.results[0].text, 'agent value');
        assert.equal((await counts())['/form'], 1);
    });

    it('⑧ 에이전트의 한글 입력과, 넘겨받은 사용자의 한글 입력을 돌려준 뒤 에이전트가 읽는다', async () => {
        const fill = await call([{ type: 'fill', selector: '#name', text: '에이전트가 쓴 값' }]);
        assert.equal(fill.results[0].value, '에이전트가 쓴 값');
        await takeover();
        assert.equal((await send('input', { input: { op: 'key', key: 'End' } })).ok, true);
        assert.equal((await send('input', { input: { op: 'type', text: ' 사용자 수정' } })).ok, true);
        await giveBack();
        const read = await call([{ type: 'extractText', selector: '#name' }]);
        assert.equal(read.results[0].text, '에이전트가 쓴 값 사용자 수정');
    });

    it('② 비활성 버튼 클릭을 기다리는 동안 넘겨받으면 클릭이 끝나기 전에는 입력을 받지 않는다', async () => {
        const id = await start([{ type: 'goto', url: `${SITE}/late?ms=3000` }, { type: 'click', selector: '#late' }]);
        await waitCount('/late', 1);
        await sleep(300);
        epoch += 1;
        assert.equal((await send('pause', { waitMs: 0 })).idle, false);
        assert.equal((await send('input', { input: { op: 'type', text: 'x' } })).error, 'busy');
        assert.equal((await send('pause', { waitMs: 15000 })).idle, true);
        assert.equal((await send('input', { input: { op: 'key', key: 'Tab' } })).ok, true);
        const res = await result(id);
        assert.deepEqual(statuses(res), ['done', 'done']);
        assert.equal(res.interrupted, undefined);
        await waitCount('/clicked', 1);
        assert.equal((await counts())['/clicked'], 1);
        await giveBack();
    });

    it('③ if·repeat 안에서 넘겨받아도 끝난 액션과 실행하지 않은 액션이 구분된다', async () => {
        const repeat = await start([
            { type: 'goto', url: `${SITE}/counter` },
            { type: 'repeat', times: 5, actions: [{ type: 'click', selector: '#inc' }, { type: 'wait', ms: 800 }] },
        ]);
        await waitCount('/inc', 2);
        await takeover();
        const res = await result(repeat);
        assert.equal(res.interrupted, 'user_takeover');
        // 회차 안에서 멈추면 그 회차의 남은 액션이, 회차 사이에서 멈추면 아무것도 notRun 에 오지 않는다(남은 회차는 펼치지 않음)
        assert.ok(res.notRun.every((s) => s.startsWith('1.r')), JSON.stringify(res.notRun));
        const rep = res.results.find((r) => r.type === 'repeat');
        assert.equal(rep.stoppedBy, 'interrupted');
        assert.ok(rep.rounds < 5);
        const clicks = res.results.filter((r) => r.type === 'click' && r.status === 'done').length;
        await sleep(300);
        assert.equal((await counts())['/inc'], clicks);
        await giveBack();

        const before = (await counts())['/inc'];
        const branch = await start([{ type: 'if', cond: { exists: '#x' }, then: [
            { type: 'wait', ms: 1500 }, { type: 'click', selector: '#inc' }, { type: 'click', selector: '#inc' },
        ] }]);
        await sleep(500);
        await takeover();
        const res2 = await result(branch);
        assert.deepEqual(res2.notRun, ['0.then.1', '0.then.2']);
        assert.deepEqual(statuses(res2), ['done', 'done', 'not_run', 'not_run']);
        assert.equal((await counts())['/inc'], before);
        await giveBack();
    });

    it('④ 낮은 세대의 늦은 run 과 이전 소유 번호의 명령은 거절된다', async () => {
        const late = await send('run', { callId: 'br_live_late', specHash: 'h', actions: [{ type: 'goto', url: `${SITE}/form` }] }, { epoch: epoch - 1 });
        assert.equal(late.error, 'stale_epoch');
        const missing = await send('result', { callId: 'br_live_late' }, { epoch: epoch - 1 });
        assert.equal(missing.state, 'missing');
        assert.ok(missing.epoch > epoch - 1);
        owner = '2';
        assert.equal((await send('ping')).ok, true);
        assert.equal((await send('ping', {}, { ownerGeneration: '1' })).error, 'stale_owner');
        assert.equal((await send('run', { callId: 'br_live_old_owner', specHash: 'h', actions: [] }, { ownerGeneration: '1' })).error, 'stale_owner');
    });

    it('⑤ allowlist·확인창 정책·시간 제한이 다음 호출로 새지 않는다', async () => {
        const blocked = await call([{ type: 'goto', url: `${SITE}/form` }], { allowlist: ['example.invalid'] });
        assert.equal(blocked.results[0].status, 'failed');
        assert.match(blocked.results[0].error, /allowlist/);
        assert.deepEqual(statuses(await call([{ type: 'goto', url: `${SITE}/form` }])), ['done']);

        const accept = await call([{ type: 'dialog', accept: true }, { type: 'goto', url: `${SITE}/confirm` }, { type: 'click', selector: '#ask' }, { type: 'wait', ms: 300 }]);
        assert.deepEqual(accept.results.flatMap((r) => r.dialogs ?? []).map((d) => d.handled), ['accepted']);
        const dismiss = await call([{ type: 'click', selector: '#ask' }, { type: 'wait', ms: 300 }]);
        assert.deepEqual(dismiss.results.flatMap((r) => r.dialogs ?? []).map((d) => d.handled), ['dismissed']);
        await sleep(300);
        const c = await counts();
        assert.deepEqual([c['/confirm-result?v=true'], c['/confirm-result?v=false']], [1, 1]);

        let t = Date.now();
        assert.equal((await call([{ type: 'waitFor', selector: '#never' }], { timeoutMs: 500 })).results[0].status, 'failed');
        assert.ok(Date.now() - t < 3000);
        t = Date.now();
        assert.equal((await call([{ type: 'waitFor', selector: '#never' }])).results[0].status, 'failed');
        assert.ok(Date.now() - t >= ACTION_TIMEOUT_MS - 500, `기본 상한으로 돌아오지 않음: ${Date.now() - t}ms`);
    });

    it('⑥ 요소 없는 클릭은 failed, 클릭 뒤 응답 전에 탭이 죽으면 unknown', async () => {
        const missing = await call([{ type: 'click', selector: '#nope' }], { timeoutMs: 1000 });
        assert.equal(missing.results[0].status, 'failed');
        const id = await start([{ type: 'goto', url: `${SITE}/crashy` }, { type: 'click', selector: '#hold' }]);
        await waitCount('/hold', 1);
        const t = Date.now();
        await docker(['exec', NAME, 'sh', '-c',
            'for p in /proc/[0-9]*; do if grep -qa -- "--type=renderer" "$p/cmdline" 2>/dev/null; then kill -9 "${p#/proc/}"; fi; done']);
        const res = await result(id);
        assert.deepEqual(statuses(res), ['done', 'unknown']);
        assert.equal(res.results[1].pageCrashed, true);
        // 클릭은 t 보다 먼저 시작했으므로 상한 전체가 아니라 절반과 비교한다(정상은 1초 안)
        assert.ok(Date.now() - t < ACTION_TIMEOUT_MS / 2, `죽은 탭의 클릭을 상한까지 기다렸습니다(${Date.now() - t}ms)`);
        assert.deepEqual(statuses(await call([{ type: 'goto', url: `${SITE}/form` }])), ['done']);
    });

    it('⑦ 사설 주소는 이동·리다이렉트·하위 요청 모두 막히고, 페이지는 데몬에 명령을 보낼 수 없다', async () => {
        assert.equal((await call([{ type: 'goto', url: 'http://127.0.0.1:8091/' }])).results[0].status, 'failed');
        assert.equal((await call([{ type: 'goto', url: `${SITE}/redirect-private` }])).results[0].status, 'failed');
        assert.equal((await call([{ type: 'goto', url: 'file:///etc/passwd' }])).results[0].status, 'failed');
        const sub = await call([{ type: 'goto', url: `${SITE}/subrequests` }, { type: 'waitFor', selector: '#loaded' }, { type: 'wait', ms: 1000 }]);
        assert.deepEqual(statuses(sub), ['done', 'done', 'done']);
        const leaked = Object.keys(await counts()).filter((k) => k.startsWith('private:'));
        assert.deepEqual(leaked, []);
        assert.equal((await send('ping')).ok, true);
        for (const header of ['Origin: http://127.0.0.1:8090', `Host: attacker.test:${PORT}`, 'Sec-Fetch-Site: same-origin']) {
            const r = await docker(['exec', '-i', NAME, 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '--noproxy', '*',
                '-H', 'content-type: application/json', '-H', header, '--data-binary', '@-', `http://127.0.0.1:${PORT}/cmd`],
            JSON.stringify({ protocol: 1, ownerGeneration: owner, epoch, op: 'ping' }));
            assert.equal(r.stdout, '403', header);
        }
    });

    it('⑨ 새 창은 현재 탭이 되고(5개까지), 다운로드는 막힌다', async () => {
        await call([{ type: 'goto', url: `${SITE}/popup` }, { type: 'click', selector: '#pop' }, { type: 'wait', ms: 500 }]);
        const now = await call([{ type: 'extractText', selector: '#name' }]);
        assert.match(now.finalUrl, /\/form\?popup=1$/);
        const dl = await call([{ type: 'goto', url: `${SITE}/popup` }, { type: 'click', selector: '#dl' }, { type: 'wait', ms: 1000 }]);
        const blocked = dl.results.flatMap((r) => r.downloads ?? []);
        assert.deepEqual(blocked, [{ blocked: true, filename: 'file.bin' }]);
        const files = await docker(['exec', NAME, 'sh', '-c', 'find /tmp -type f -path "*playwright-artifacts*"']);
        assert.equal(files.stdout.trim(), '');
        await call([{ type: 'goto', url: `${SITE}/popup` }, { type: 'click', selector: '#many' }, { type: 'wait', ms: 1500 }]);
        const ping = await send('ping');
        assert.ok(ping.tabs <= 5, `탭 ${ping.tabs}개`);
    });

    it('⑩ 로그인 상태(storageState)를 받아 새 context 로 되살린다', async () => {
        const seeded = await call([{ type: 'goto', url: `${SITE}/echo-state` }, { type: 'extractText', selector: '#cookie' }]);
        assert.match(seeded.results[1].text, /pre=seeded/);
        await call([{ type: 'goto', url: `${SITE}/set-state` }, { type: 'waitFor', selector: '#set' }]);
        const { storageState } = await send('state');
        assert.ok(storageState.cookies.some((c) => c.name === 'sid' && c.value === 'abc123'));
        const before = (await send('ping')).instanceId;
        const reset = await send('reset', { storageState });
        assert.deepEqual([reset.ok, reset.stateRestored], [true, true]);
        assert.notEqual(reset.instanceId, before);
        const echoed = await call([{ type: 'goto', url: `${SITE}/echo-state` }, { type: 'extractText', selector: '#cookie' }, { type: 'extractText', selector: '#ls' }]);
        assert.match(echoed.results[1].text, /sid=abc123/);
        assert.equal(echoed.results[2].text, 'v-한글');
    });

    it('⑪ 멈춘 페이지에서 사용자 입력은 정해진 시간 안에 실패로 답하고, resume·reset 이 듣고 새 페이지에서 이어진다', async () => {
        assert.deepEqual(statuses(await call([{ type: 'goto', url: `${SITE}/hang?ms=200` }])), ['done']);
        await sleep(500);
        await takeover();
        const t0 = Date.now();
        // 입력이 막혀 있는 동안 보낸 resume 은 입력의 상한 뒤에 처리된다(무한히 밀리지 않는다)
        const typing = send('input', { input: { op: 'type', text: 'abc' } });
        await sleep(200);
        const resumed = send('resume');
        const typed = await typing;
        assert.deepEqual([typed.ok, typed.error], [false, 'input_timeout']);
        assert.ok(Date.now() - t0 < INPUT_TIMEOUT_MS + 4000, `입력 응답 ${Date.now() - t0}ms`);
        assert.equal((await resumed).ok, true);
        assert.ok(Date.now() - t0 < INPUT_TIMEOUT_MS + 6000, `resume 응답 ${Date.now() - t0}ms`);
        // 멈춘 탭은 버려지고 새 빈 탭이 현재 탭이다 — 에이전트 호출이 이어진다
        const after = await call([{ type: 'goto', url: `${SITE}/form` }, { type: 'fill', selector: '#name', text: '이어짐' }]);
        assert.deepEqual(statuses(after), ['done', 'done']);
        // 다시 멈춘 페이지에서: 화면·상태 읽기는 상한 안에 실패로 답하고 reset 이 듣는다
        await call([{ type: 'goto', url: `${SITE}/hang?ms=200` }]);
        await sleep(500);
        const t1 = Date.now();
        const observed = await send('observe');
        assert.deepEqual([observed.ok, observed.error], [false, 'observe_timeout']);
        assert.equal((await send('state')).error, 'state_timeout');
        assert.ok(Date.now() - t1 < 2 * READ_TIMEOUT_MS + 4000, `읽기 응답 ${Date.now() - t1}ms`);
        const before = (await send('ping')).instanceId;
        const reset = await send('reset', {});
        assert.equal(reset.ok, true);
        assert.notEqual(reset.instanceId, before);
        const fresh = await call([{ type: 'goto', url: `${SITE}/form` }, { type: 'extractText', selector: '#name' }]);
        assert.deepEqual(statuses(fresh), ['done', 'done']);
    });

    it('⑫ 에이전트 호출 도중 페이지가 멈추면 그 액션만 상한 뒤 끊기고(쓰기는 unknown) 인계·다음 호출이 막히지 않는다', async () => {
        const limit = ACTION_TIMEOUT_MS + HANG_MARGIN_MS;
        await call([{ type: 'goto', url: `${SITE}/hang?ms=200` }]);
        await sleep(500);
        const t0 = Date.now();
        const id = await start([{ type: 'extractText' }, { type: 'extractText', selector: '#t' }]);
        await sleep(300);
        // 실행 중에도 ping·pause 는 바로 답하고, 진행 중 액션이 끊긴 뒤 인계가 된다
        assert.equal((await send('ping')).busy, true);
        epoch += 1;
        assert.equal((await send('pause', { waitMs: 0 })).idle, false);
        assert.equal((await send('pause', { waitMs: 15000 })).idle, true);
        const read = await result(id);
        await giveBack();
        assert.ok(Date.now() - t0 < limit + 4000, `읽기 액션 ${Date.now() - t0}ms`);
        // 실패한 액션에서 흐름이 멈춘다(종전과 같다) — 다른 탭으로 넘어가 이어 실행하지 않는다
        assert.equal(read.results.length, 1);
        assert.deepEqual([read.results[0].status, read.results[0].pageHung], ['failed', true]);
        // 조건 평가가 멈추면 조건 오류(failed), 키 입력이 멈추면 unknown
        await call([{ type: 'goto', url: `${SITE}/hang?ms=200` }]);
        await sleep(500);
        const cond = await call([{ type: 'if', cond: { exists: '#q' }, then: [{ type: 'extractText', selector: '#q' }] }]);
        assert.equal(cond.results[0].status, 'failed');
        await call([{ type: 'goto', url: `${SITE}/hang?ms=200` }]);
        await sleep(500);
        const press = await call([{ type: 'press', key: 'Enter' }]);
        assert.deepEqual([press.results[0].status, press.results[0].pageHung], ['unknown', true]);
        const html = await call([{ type: 'goto', url: `${SITE}/hang?ms=200` }, { type: 'wait', ms: 500 }, { type: 'extractHtml' }]);
        assert.deepEqual(statuses(html), ['done', 'done', 'failed']);
        // 그 뒤에도 같은 데몬에서 이어진다
        assert.deepEqual(statuses(await call([{ type: 'goto', url: `${SITE}/form` }, { type: 'extractText', selector: '#name' }])), ['done', 'done']);
    });

    it('⑬ 없는 키 이름의 press 는 아무것도 보내지 않고 failed', async () => {
        const first = await call([{ type: 'goto', url: `${SITE}/form` }, { type: 'press', key: 'Ctrl+a' }]);
        assert.deepEqual(statuses(first), ['done', 'failed']);
        assert.match(first.results[1].error, /알 수 없는 키 이름/);
        // 조합키의 뒤 토큰이 틀려도 앞 키를 누르기 전에 거절한다
        assert.deepEqual(statuses(await call([{ type: 'press', key: 'Control+enterr' }])), ['failed']);
        assert.deepEqual(statuses(await call([{ type: 'press', key: 'ㄱ' }])), ['failed']);
        // Control 이 눌린 채 남지 않았다 — 이어서 친 글자가 그대로 들어간다
        assert.deepEqual(statuses(await call([{ type: 'fill', selector: '#name', text: '' }, { type: 'press', key: 'x' }])), ['done', 'done']);
        assert.equal((await call([{ type: 'extractText', selector: '#name' }])).results[0].text, 'x');
        assert.deepEqual(statuses(await call([{ type: 'press', key: 'Control+a' }])), ['done']);
    });

    it('⑭ 화면 흐름 — hello 뒤 곧바로 화면, 이동하면 새 주소의 화면, 넘겨받으면 paused·새 세대, 닫으면 데몬이 흐름을 놓는다', async () => {
        await call([{ type: 'goto', url: `${SITE}/form` }]);
        const s = openStream('live-test-stream-1');
        try {
            await waitFor(() => s.lines[0], 15000, 'hello');
            assert.deepEqual(s.lines[0], { type: 'hello', version: 1 });
            const first = await waitFor(() => s.frames()[0], 15000, '첫 화면');
            assert.ok(first.image.length > 100, 'JPEG base64');
            assert.match(first.url, /\/form$/);
            assert.equal(first.paused, false);

            // 에이전트가 이동하면 새 주소의 화면이 흐름으로 온다(폴링 없이)
            await call([{ type: 'goto', url: `${SITE}/counter` }]);
            await waitFor(() => s.frames().some((f) => /\/counter$/.test(f.url)), 15000, '이동 뒤 화면');

            // 넘겨받으면 화면이 그대로여도(다시 그려지지 않아도) 같은 흐름에 paused·새 세대의 화면이 한 장 온다
            await takeover();
            const paused = await waitFor(() => s.frames().find((f) => f.paused && f.epoch === epoch), 15000, '넘겨받은 뒤 화면');
            assert.equal(paused.epoch, epoch);
            await giveBack();
            assert.equal(s.frames().every((f) => typeof f.at === 'number'), true);
        } finally {
            await s.stop();
        }
        // 흐름이 닫히면 데몬 쪽 구독자도 0 — 새 흐름을 다시 열 수 있다(상한 4)
        const again = [1, 2, 3, 4].map((n) => openStream(`live-test-stream-r${n}`));
        try {
            await waitFor(() => again.every((x) => x.lines[0]?.type === 'hello'), 15000, '다시 연 흐름 4개');
        } finally {
            for (const x of again) await x.stop();
        }
    });
});
