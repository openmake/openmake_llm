import { BROWSER_DAEMON, browserDaemonEnvLabel } from '../../config/agent-task-browser-web';
import { getTaskSandboxConfig } from '../../config/task-sandbox';
import type { ExecResult } from './executor';
import {
    BrowserDaemonError, buildBrowserDaemonBody, buildBrowserDaemonExecArgs, buildBrowserDaemonRunArgs, classifyDaemonExec,
    ensureBrowserDaemon, runNeverAccepted, sendBrowserDaemonCommand, stopBrowserDaemon, toDaemonResult, type BrowserDaemonOutcome,
} from './browser-daemon-client';
import { browserDaemonEgressLabel } from './browser-daemon-args';
import { isolationFlags } from './sandbox-docker-cli';

const mockLogged: string[] = [];
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({
        debug: (m: string) => mockLogged.push(m), info: (m: string) => mockLogged.push(m),
        warn: (m: string) => mockLogged.push(m), error: (m: string) => mockLogged.push(m),
    }),
}));

const cfg = { ...getTaskSandboxConfig(), egressProxyEnabled: false, browserNetwork: 'bridge', workspaceRoot: '/srv/omk-ws' };
const exec = (over: Partial<ExecResult>): ExecResult => ({
    stdout: '', stderr: '', exitCode: 0, truncated: false, timedOut: false, durationMs: 1, ...over,
});
const reply = (body: Record<string, unknown>) => exec({ stdout: JSON.stringify({ instanceId: 'inst', epoch: 2, ownerGeneration: '1', ok: true, ...body }) });
const fence = { ownerGeneration: '7', epoch: 3 };

describe('공유 브라우저 데몬 시작 인자', () => {
    it('작업 폴더를 붙이지 않고, 격리 플래그는 영속 샌드박스와 같다', () => {
        const args = buildBrowserDaemonRunArgs('task-1', cfg, { guardEnv: [] });
        expect(args).not.toContain('-v');
        expect(args.some((a) => a.includes('/workspace'))).toBe(false);
        const flags = (list: string[]) => list.slice(list.indexOf('--cap-drop'), list.indexOf('--tmpfs', list.indexOf('--tmpfs') + 1) + 2);
        expect(flags(args)).toEqual(isolationFlags(cfg));
        expect(args.slice(0, 6)).toEqual(['run', '-d', '--rm', '--init', '--name', 'omk-browser-task-1']);
        expect(args.slice(-3)).toEqual([cfg.image, 'node', BROWSER_DAEMON.SCRIPT_PATH]);
        expect(args).toEqual(expect.arrayContaining(['--network', 'bridge', '--read-only', '--user', cfg.user]));
        // 멈춘 페이지에서도 넘겨받기 입력이 정해진 시간 안에 답하도록 상한을 넘긴다
        expect(args).toEqual(expect.arrayContaining(['-e', `OMK_INPUT_TIMEOUT_MS=${BROWSER_DAEMON.INPUT_TIMEOUT_MS}`]));
    });

    it('설치 환경·작업·규약 버전 라벨을 단다', () => {
        const args = buildBrowserDaemonRunArgs('task-1', cfg, { guardEnv: [] });
        const labels = args.flatMap((a, k) => (args[k - 1] === '--label' ? [a] : []));
        expect(labels).toEqual([
            'omk.role=browser', 'omk.task=task-1', `omk.env=${browserDaemonEnvLabel('/srv/omk-ws')}`, `omk.browser-protocol=${BROWSER_DAEMON.PROTOCOL}`,
            `omk.egress=${browserDaemonEgressLabel(cfg)}`,
        ]);
        // 외부 연결 설정(망·프록시 주소)이 바뀌면 지문이 달라져 다시 띄운다
        expect(browserDaemonEgressLabel(cfg)).toBe(browserDaemonEgressLabel({ ...cfg }));
        expect(browserDaemonEgressLabel({ ...cfg, browserNetwork: 'other-net' })).not.toBe(browserDaemonEgressLabel(cfg));
        expect(browserDaemonEgressLabel({ ...cfg, egressProxyEnabled: true, egressProxyPort: 8888 }))
            .not.toBe(browserDaemonEgressLabel({ ...cfg, egressProxyEnabled: true, egressProxyPort: 8889 }));
        expect(browserDaemonEnvLabel('/srv/omk-ws')).toBe(browserDaemonEnvLabel('/srv/omk-ws'));
        expect(browserDaemonEnvLabel('/srv/omk-ws')).not.toBe(browserDaemonEnvLabel('/srv/other'));
        expect(browserDaemonEnvLabel('/x', { TASK_SANDBOX_BROWSER_ENV_LABEL: 'prod 1' })).toBe('prod_1');
    });

    it('프록시가 있으면 internal 망과 프록시를, 없으면 검사 프록시 설정을 넘긴다', () => {
        const viaProxy = buildBrowserDaemonRunArgs('t', cfg, { proxyUrl: 'http://omk-egress-proxy:8888' });
        expect(viaProxy).toEqual(expect.arrayContaining(['--network', cfg.egressNetwork, '-e', 'BROWSER_PROXY=http://omk-egress-proxy:8888']));
        const guarded = buildBrowserDaemonRunArgs('t', cfg, { guardEnv: ['BROWSER_GUARD_ALLOWED_HOSTS=10.0.0.5'] });
        expect(guarded).toEqual(expect.arrayContaining(['-e', 'BROWSER_GUARD_ALLOWED_HOSTS=10.0.0.5']));
        expect(guarded.some((a) => a.startsWith('BROWSER_PROXY='))).toBe(false);
    });

    it('본문은 stdin 으로만 넘기고 늘 규약·소유 번호·세대를 싣는다', () => {
        const args = buildBrowserDaemonExecArgs('omk-browser-t');
        expect(args.slice(0, 4)).toEqual(['exec', '-i', 'omk-browser-t', 'curl']);
        expect(args).toEqual(expect.arrayContaining(['--data-binary', '@-', '--noproxy', '*']));
        expect(Number(args[args.indexOf('--max-time') + 1]) * 1000).toBeLessThan(BROWSER_DAEMON.COMMAND_TIMEOUT_MS);
        expect(JSON.parse(buildBrowserDaemonBody(fence, { op: 'result', callId: 'br_1', waitMs: 100 })))
            .toEqual({ protocol: BROWSER_DAEMON.PROTOCOL, ownerGeneration: '7', epoch: 3, op: 'result', callId: 'br_1', waitMs: 100 });
    });
});

describe('공유 브라우저 데몬 응답 판정', () => {
    it('시간 초과는 실패가 아니라 모름, 데몬이 없을 때만 없음', () => {
        expect(classifyDaemonExec(exec({ timedOut: true, exitCode: -1 }))).toEqual({ kind: 'unknown', reason: 'timeout' });
        expect(classifyDaemonExec(exec({ exitCode: 28 }))).toEqual({ kind: 'unknown', reason: 'timeout' });
        expect(classifyDaemonExec(exec({ exitCode: 52 }))).toEqual({ kind: 'unknown', reason: 'transport' });
        expect(classifyDaemonExec(exec({ exitCode: 0, stdout: '{"ok":tr' }))).toEqual({ kind: 'unknown', reason: 'bad_reply' });
        expect(classifyDaemonExec(exec({ exitCode: 0, truncated: true, stdout: '{}' }))).toEqual({ kind: 'unknown', reason: 'bad_reply' });
        expect(classifyDaemonExec(exec({ exitCode: 7 }))).toEqual({ kind: 'unavailable', reason: 'not_listening' });
        expect(classifyDaemonExec(exec({ exitCode: 1, stderr: 'Error response from daemon: No such container: omk-browser-x' })))
            .toEqual({ kind: 'unavailable', reason: 'no_container' });
        expect(classifyDaemonExec(reply({ state: 'missing' }))).toMatchObject({ kind: 'reply', reply: { instanceId: 'inst', epoch: 2 } });
    });

    it('result 응답을 실행 판정 입력으로 바꾼다', () => {
        const r = (body: Record<string, unknown>) => classifyDaemonExec(reply(body));
        expect(toDaemonResult({ kind: 'unknown', reason: 'timeout' })).toEqual({ state: 'timeout' });
        expect(toDaemonResult({ kind: 'unavailable', reason: 'no_container' })).toEqual({ state: 'unavailable' });
        expect(toDaemonResult(r({ ok: false, error: 'stale_owner' }))).toEqual({ state: 'stale_owner' });
        expect(toDaemonResult(r({ ok: false, error: 'busy' }))).toEqual({ state: 'timeout' });
        expect(toDaemonResult(r({ state: 'missing' }))).toEqual({ state: 'missing', instanceId: 'inst', epoch: 2 });
        expect(toDaemonResult(r({ state: 'done', result: { results: [{ status: 'unknown' }] } })))
            .toEqual({ state: 'done', instanceId: 'inst', epoch: 2, results: [{ status: 'unknown' }] });
        // 결과 없이 끝난 표시를 같은 id 로 다시 보내면 데몬이 실행하지 않아 조회가 끝나지 않는다
        expect(toDaemonResult(r({ state: 'done', acked: true }))).toEqual({ state: 'unavailable' });
        // 실행 도중 데몬 오류 — 빈 results 를 "아무 일도 없었음(done)"으로 읽지 않는다
        expect(toDaemonResult(r({ state: 'done', result: { ok: false, results: [], aborted: true, error: 'x' } })))
            .toEqual({ state: 'unavailable' });
        expect(toDaemonResult(r({ state: 'done', result: { ok: false, results: [], error: 'flow' } })))
            .toEqual({ state: 'done', instanceId: 'inst', epoch: 2, results: [] });
    });
});

describe('공유 브라우저 데몬 클라이언트', () => {
    function docker(responses: Array<(args: string[]) => ExecResult | undefined>) {
        const calls: Array<{ args: string[]; input?: string | Buffer }> = [];
        const run = jest.fn(async (_d: string, args: string[], opts: { input?: string | Buffer }) => {
            calls.push({ args, input: opts.input });
            for (const respond of responses) {
                const out = respond(args);
                if (out) return out;
            }
            return exec({ exitCode: 1, stderr: 'unexpected' });
        });
        return { run, calls };
    }
    const labels = (protocol: string, env = browserDaemonEnvLabel(cfg.workspaceRoot), egress = browserDaemonEgressLabel(cfg)) =>
        JSON.stringify({ 'omk.role': 'browser', 'omk.env': env, 'omk.browser-protocol': protocol, 'omk.egress': egress });
    const isInspect = (args: string[]) => args[0] === 'inspect';
    const isPing = (args: string[], input?: unknown) => args[0] === 'exec' && String(input).includes('"op":"ping"');

    it('본문·응답을 로그에 남기지 않는다', async () => {
        mockLogged.length = 0;
        const { run, calls } = docker([
            (a) => (a[0] === 'exec' && calls.length === 1 ? exec({ exitCode: 28, stderr: 'curl: (28) Operation timed out' }) : undefined),
            () => reply({ ok: false, error: 'input_failed', message: '비밀번호1234 입력 실패' }),
        ]);
        const secret = { op: 'input', input: { op: 'type', text: '비밀번호1234' } } as const;
        expect(await sendBrowserDaemonCommand('t', fence, secret, cfg, { run })).toEqual({ kind: 'unknown', reason: 'timeout' });
        expect(await sendBrowserDaemonCommand('t', fence, secret, cfg, { run })).toMatchObject({ kind: 'reply', reply: { ok: false } });
        expect(String(calls[0].input)).toContain('비밀번호1234');
        expect(calls[0].args.join(' ')).not.toContain('비밀번호1234');
        expect(mockLogged).toHaveLength(2);
        for (const line of mockLogged) expect(line).not.toContain('비밀번호1234');
    });

    it('떠 있는 같은 규약의 데몬은 그대로 쓰고, 옛 세션 컨테이너는 지우고 새로 띄운다', async () => {
        const healthy = docker([
            (a) => (isInspect(a) ? exec({ stdout: `${labels('1')}\ttrue\t\n` }) : undefined),
            (a) => (a[0] === 'exec' ? reply({}) : undefined),
        ]);
        expect(await ensureBrowserDaemon('t', fence, cfg, { run: healthy.run }))
            .toEqual({ instanceId: 'inst', epoch: 2, initialized: false, paused: false, started: false });
        expect(healthy.calls.some((c) => c.args[0] === 'run' || c.args[0] === 'rm')).toBe(false);

        let started = false;
        const legacy = docker([
            (a) => (isInspect(a) ? exec({ stdout: 'null\ttrue\t/workspace \n' }) : undefined),
            (a) => (a[0] === 'rm' ? exec({}) : undefined),
            (a) => (a[0] === 'run' ? (started = true, exec({ stdout: 'cid' })) : undefined),
            (a) => (a[0] === 'exec' ? (started ? reply({ epoch: 0 }) : exec({ exitCode: 7 })) : undefined),
        ]);
        expect(await ensureBrowserDaemon('t', fence, cfg, { run: legacy.run, proxyUrl: async () => undefined }))
            .toEqual({ instanceId: 'inst', epoch: 0, initialized: false, paused: false, started: true });
        const order = legacy.calls.map((c) => c.args[0]);
        expect(order.indexOf('rm')).toBeLessThan(order.indexOf('run'));
        expect(legacy.calls.find((c) => c.args[0] === 'run')!.args).not.toContain('-v');
    });

    it('외부 연결 설정이 바뀌었거나 브라우저만 죽은 데몬은 지우고 새로 띄운다', async () => {
        for (const stale of [
            { inspect: `${labels('1', undefined, 'old-egress')}\ttrue\t\n`, ping: () => reply({}) },
            { inspect: `${labels('1')}\ttrue\t\n`, ping: () => reply({ browserAlive: false }) },
        ]) {
            let started = false;
            const d = docker([
                (a) => (isInspect(a) ? exec({ stdout: stale.inspect }) : undefined),
                (a) => (a[0] === 'rm' ? exec({}) : undefined),
                (a) => (a[0] === 'run' ? (started = true, exec({ stdout: 'cid' })) : undefined),
                (a) => (a[0] === 'exec' ? (started ? reply({ instanceId: 'fresh', epoch: 0 }) : stale.ping()) : undefined),
            ]);
            expect(await ensureBrowserDaemon('t', fence, cfg, { run: d.run, proxyUrl: async () => undefined }))
                .toEqual({ instanceId: 'fresh', epoch: 0, initialized: false, paused: false, started: true });
            const order = d.calls.map((c) => c.args[0]);
            expect(order.indexOf('rm')).toBeGreaterThan(-1);
            expect(order.indexOf('rm')).toBeLessThan(order.indexOf('run'));
        }
    });

    it('다른 설치의 컨테이너는 건드리지 않고, 응답을 모르는 데몬은 지우지 않는다', async () => {
        const foreign = docker([(a) => (isInspect(a) ? exec({ stdout: `${labels('1', 'other')}\ttrue\t\n` }) : undefined)]);
        await expect(ensureBrowserDaemon('t', fence, cfg, { run: foreign.run })).rejects.toMatchObject({ code: 'foreign' });
        expect(await stopBrowserDaemon('t', cfg, { run: foreign.run })).toBe(false);
        expect(foreign.calls.some((c) => c.args[0] === 'rm')).toBe(false);

        const silent = docker([
            (a) => (isInspect(a) ? exec({ stdout: `${labels('1')}\ttrue\t\n` }) : undefined),
            (a) => (a[0] === 'exec' ? exec({ exitCode: 28 }) : undefined),
        ]);
        await expect(ensureBrowserDaemon('t', fence, cfg, { run: silent.run })).rejects.toBeInstanceOf(BrowserDaemonError);
        expect(silent.calls.some((c) => c.args[0] === 'rm')).toBe(false);
    });

    it('바로 끝난 데몬은 기다리지 않고 지운 뒤 실패를 알린다', async () => {
        const dead = docker([
            (a) => (isInspect(a) ? exec({ exitCode: 1, stderr: 'Error: No such object: omk-browser-t' }) : undefined),
            (a) => (a[0] === 'run' || a[0] === 'rm' ? exec({}) : undefined),
            (a) => (a[0] === 'exec' ? exec({ exitCode: 1, stderr: 'No such container: omk-browser-t' }) : undefined),
        ]);
        const sleep = jest.fn(async () => {});
        await expect(ensureBrowserDaemon('t', fence, cfg, { run: dead.run, sleep, proxyUrl: async () => undefined }))
            .rejects.toMatchObject({ code: 'not_ready' });
        expect(sleep).not.toHaveBeenCalled();
        expect(dead.calls.filter((c) => c.args[0] === 'rm')).toHaveLength(1);
        expect(dead.calls.filter((c) => isPing(c.args, c.input))).toHaveLength(1);
    });

    /** 이름으로 컨테이너 하나를 흉내 낸다 — run 은 같은 이름이 있으면 실패하고, 데몬은 listenAfter 번째 ping 부터 듣는다 */
    function fakeHost(opts: { exists?: boolean; listenAfter?: number } = {}) {
        let generation = opts.exists ? 1 : 0;
        let present = opts.exists ?? false;
        let pings = 0;
        const ops: string[] = [];
        const run = jest.fn(async (_d: string, args: string[]) => {
            await new Promise((r) => setTimeout(r, 1));
            ops.push(args[0]);
            if (args[0] === 'inspect') return present ? exec({ stdout: `${labels('1')}\ttrue\t\n` }) : exec({ exitCode: 1, stderr: 'No such object' });
            if (args[0] === 'rm') { present = false; return exec({}); }
            if (args[0] === 'run') {
                if (present) return exec({ exitCode: 125, stderr: 'docker: Error response from daemon: Conflict. The container name "/omk-browser-t" is already in use by container "abc".' });
                present = true; generation++; pings = 0;
                return exec({ stdout: 'cid' });
            }
            if (!present) return exec({ exitCode: 1, stderr: 'No such container: omk-browser-t' });
            return ++pings > (opts.listenAfter ?? 0) ? reply({ instanceId: `gen-${generation}`, epoch: 0, initialized: false, paused: false }) : exec({ exitCode: 7 });
        });
        return { run, ops, appear: () => { present = true; generation++; } };
    }
    const noProxy = async () => undefined;
    const fast = async () => { await new Promise((r) => setTimeout(r, 1)); };

    it('에이전트의 첫 실행과 넘겨받기가 겹쳐도 한 번만 띄우고, 준비 중인 컨테이너를 지우지 않는다', async () => {
        const host = fakeHost({ listenAfter: 3 });
        const deps = { run: host.run, sleep: fast, proxyUrl: noProxy };
        const [a, b] = await Promise.all([ensureBrowserDaemon('t', fence, cfg, deps), ensureBrowserDaemon('t', fence, cfg, deps)]);
        expect(a).toEqual({ instanceId: 'gen-1', epoch: 0, initialized: false, paused: false, started: true });
        expect(b).toMatchObject({ instanceId: 'gen-1', started: false });
        expect(host.ops.filter((op) => op === 'run')).toHaveLength(1);
        expect(host.ops).not.toContain('rm');
    });

    it('다른 서버가 먼저 띄워 이름이 겹치면 지우지 않고 그 데몬이 준비되기를 기다려 쓴다', async () => {
        const host = fakeHost({ listenAfter: 2 });
        // 확인한 뒤 시작하기 직전에 다른 서버가 띄웠다
        const deps = { run: host.run, sleep: fast, proxyUrl: async () => { host.appear(); return undefined; } };
        expect(await ensureBrowserDaemon('t', fence, cfg, deps)).toMatchObject({ instanceId: 'gen-1', started: false });
        expect(host.ops).not.toContain('rm');

        // 이미 떠 있지만 아직 듣지 않는 컨테이너도 마찬가지다
        const starting = fakeHost({ exists: true, listenAfter: 2 });
        expect(await ensureBrowserDaemon('t', fence, cfg, { run: starting.run, sleep: fast, proxyUrl: noProxy })).toMatchObject({ instanceId: 'gen-1', started: false });
        expect(starting.ops).not.toContain('rm');
    });

    it('확인 직후 다른 설치·다른 설정이 같은 이름으로 먼저 띄웠으면 그 데몬을 쓰지 않는다', async () => {
        const conflictRun = exec({ exitCode: 125, stderr: 'docker: Error response from daemon: Conflict. The container name "/omk-browser-t" is already in use by container "abc".' });
        for (const [theirs, code] of [[labels('1', 'other'), 'foreign'], [labels('1', undefined, 'other-egress'), 'not_ready']] as const) {
            let inspected = 0;
            const host = docker([
                (a) => (isInspect(a) ? (++inspected === 1
                    ? exec({ exitCode: 1, stderr: 'Error: No such object: omk-browser-t' })
                    : exec({ stdout: `${theirs}\ttrue\t\n` })) : undefined),
                (a) => (a[0] === 'run' ? conflictRun : undefined),
                () => reply({ instanceId: 'theirs', epoch: 0, initialized: false, paused: false }),
            ]);
            await expect(ensureBrowserDaemon('t', fence, cfg, { run: host.run, sleep: fast, proxyUrl: noProxy })).rejects.toMatchObject({ code });
            expect(host.calls.some((c) => isPing(c.args, c.input))).toBe(false);
            expect(host.calls.some((c) => c.args[0] === 'rm')).toBe(false);
        }
    });

    it('종료는 띄우는 중인 것이 끝난 뒤에 내린다 — 다른 작업의 줄은 막지 않는다', async () => {
        const host = fakeHost({ listenAfter: 3 });
        const deps = { run: host.run, sleep: fast, proxyUrl: noProxy };
        const starting = ensureBrowserDaemon('t', fence, cfg, deps);
        const stopping = stopBrowserDaemon('t', cfg, deps);
        await expect(starting).resolves.toMatchObject({ started: true });
        expect(await stopping).toBe(true);
        expect(host.ops.lastIndexOf('rm')).toBeGreaterThan(host.ops.lastIndexOf('exec'));

        let finish: () => void = () => undefined;
        const stuck = new Promise<void>((r) => { finish = r; });
        const slow = ensureBrowserDaemon('slow', fence, cfg, { ...deps, run: async () => { await stuck; return exec({ exitCode: 1, stderr: 'boom' }); } });
        const other = fakeHost();
        await expect(ensureBrowserDaemon('other', fence, cfg, { ...deps, run: other.run })).resolves.toMatchObject({ started: true });
        finish();
        await expect(slow).rejects.toBeInstanceOf(BrowserDaemonError);
        // 앞의 것이 실패해도 같은 작업의 다음 차례는 돈다
        await expect(ensureBrowserDaemon('slow', fence, cfg, { ...deps, run: fakeHost().run })).resolves.toMatchObject({ started: true });
    });

    it('run 거절이 접수된 적 없음을 뜻하는 때를 가린다', () => {
        const rejected = (error: string, instanceId = 'inst') => classifyDaemonExec(reply({ ok: false, error, instanceId }));
        for (const error of ['not_initialized', 'bad_request', 'closing']) expect(runNeverAccepted(rejected(error), 'inst', false)).toBe(true);
        // 다시 보낸 run 이면 앞선 run 이 닿았을 수 있다 — 닫히는 데몬은 중복 확인 전에 거절한다
        expect(runNeverAccepted(rejected('closing'), 'inst', true)).toBe(false);
        expect(runNeverAccepted(rejected('not_initialized'), 'inst', true)).toBe(true);
        expect(runNeverAccepted(rejected('not_initialized', 'other'), 'inst', false)).toBe(false);
        for (const error of ['stale_epoch', 'stale_owner', 'hash_mismatch']) expect(runNeverAccepted(rejected(error), 'inst', false)).toBe(false);
        expect(runNeverAccepted({ kind: 'unknown', reason: 'timeout' }, 'inst', false)).toBe(false);
        expect(runNeverAccepted(classifyDaemonExec(reply({ accepted: true })), 'inst', false)).toBe(false);
    });

    it('종료는 사라진 것을 확인한다', async () => {
        let removed = false;
        const { run } = docker([
            (a) => (isInspect(a) ? (removed ? exec({ exitCode: 1, stderr: 'No such object' }) : exec({ stdout: `${labels('1')}\ttrue\t\n` })) : undefined),
            (a) => (a[0] === 'rm' ? (removed = true, exec({})) : undefined),
        ]);
        expect(await stopBrowserDaemon('t', cfg, { run })).toBe(true);
        const outcome: BrowserDaemonOutcome = await sendBrowserDaemonCommand('t', fence, { op: 'ping' }, cfg, {
            run: async () => exec({ exitCode: 1, stderr: 'No such container: omk-browser-t' }),
        });
        expect(outcome).toEqual({ kind: 'unavailable', reason: 'no_container' });
    });
});
