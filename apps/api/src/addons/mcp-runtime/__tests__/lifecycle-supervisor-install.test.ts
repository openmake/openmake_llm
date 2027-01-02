/**
 * 깨진 npx 캐시를 치운 뒤의 재설치 — 상한을 올려 한 번 띄워 설치를 마치고 닫은 뒤, 원래 상한으로 띄운다.
 * 설치가 1.5GB 까지 쓰는 서버가 있다(agentdb·ruflo·agentic-flow 실측) — 평소 상한으로는 치워도 다시 끊긴다.
 */
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

import { releaseClock } from '../release-clock';
import { MCPLifecycleSupervisor, type ServerSpawnConfig } from '../lifecycle-supervisor';
import { UserMCPPool } from '../user-pool';
import { parseConnectError, withStderrCause } from '../connect-error';
import { MCP_INSTALL_LEFTOVER_MESSAGE } from '../install-recovery';
import { MCP_INSTALL_RECOVERY } from '../../../config/mcp-install-recovery';
import { MCP_RUNNER_CACHE_REPAIRED_NOTE, type FailedStart, type RunnerCacheRepairOutcome } from '../runner-cache-repair';
import { beginMcpShutdown, resetMcpShutdownForTest } from '../shutdown-state';

const env = process.env;
beforeEach(() => { process.env = { ...env, MCP_SANDBOX_ENABLED: 'true', MCP_SANDBOX_MEMORY: '512m' }; });
afterEach(() => { process.env = env; resetMcpShutdownForTest(); });

const row = (id: string, over: Record<string, unknown> = {}) => ({
    id, user_id: 'u-1', name: id, transport_type: 'stdio' as const, command: 'npx', args: ['-y', 'ruflo@3.88.29'], env: {}, url: null,
    visibility: 'user_private' as const, catalog_template_id: null, auto_spawn: true, enabled: true, created_at: '', updated_at: '', lifecycle: 'per_session', ...over,
});
const closed = (): unknown => new Error('MCP error -32000: Connection closed');
const timedOut = (): unknown => new Error('MCP error -32001: Request timed out');
const broken = (): unknown => withStderrCause(closed(), 'npm error path /home/node/.cache/npm/_npx/d48a43ed96baaf3a/package.json\nnpm error enoent ENOENT: no such file or directory');

type Plan = Record<string, Array<(() => unknown) | 'ok' | 'hang'>>;

/** 서버마다 띄운 순서대로 연결 결과를 정한다. 일어난 일을 순서대로 적는다 */
function setup(plan: Plan, over: { row?: Record<string, unknown>; repaired?: boolean; remove?: (name: string) => Promise<void> } = {}) {
    const log: string[] = [];
    /** 시작의 라벨 → 서버 이름 */
    const starts = new Map<string, string>();
    const repo = {
        listUserServers: jest.fn().mockResolvedValue([]),
        getServerById: jest.fn().mockImplementation(async (id: string) => row(id, over.row)),
        decryptEnvForSpawn: jest.fn().mockResolvedValue({}),
        recordInstanceTransition: jest.fn().mockResolvedValue(undefined),
        recordToolsRefreshed: jest.fn().mockResolvedValue(undefined),
        getCatalogToolAllowlist: jest.fn().mockResolvedValue(null),
        listAutoSpawnUserIds: jest.fn().mockResolvedValue([]),
        closeOrphanInstances: jest.fn().mockResolvedValue(0),
    };
    const clientFactory = jest.fn((config: ServerSpawnConfig) => {
        const name = `${config.id}${config.installing ? '(설치)' : ''}`;
        starts.set(`openmake.startId=${config.startId}`, name);
        const next = plan[config.id].shift() ?? 'ok';
        let abort: (e: unknown) => void = () => undefined;
        return {
            connect: jest.fn(async () => {
                log.push(`띄움 ${name}`);
                await new Promise((r) => setTimeout(r, 5));
                if (next === 'hang') await new Promise((_, reject) => { abort = reject; });
                if (typeof next === 'function') throw next();
                log.push(`연결 ${name}`);
            }),
            disconnect: jest.fn(async () => { log.push(`닫음 ${name}`); abort(closed()); }),
            on: jest.fn(), getPid: jest.fn().mockReturnValue(7), getStatus: jest.fn().mockReturnValue({ status: 'connected' }),
        };
    });
    const repairRunnerCache = jest.fn(async (id: string, _error: unknown, _failed: FailedStart): Promise<RunnerCacheRepairOutcome> => {
        log.push(`치움 ${id}`);
        return over.repaired === false ? { repaired: false, reason: 'in_use' } : { repaired: true, entry: 'd48a43ed96baaf3a' };
    });
    const removeContainers = jest.fn(async (label: string) => { const name = String(starts.get(label)); log.push(`없앰 ${name}`); await over.remove?.(name); });
    const userPool = new UserMCPPool();
    const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: clientFactory as never, repairRunnerCache, removeContainers });
    const rows = (): Array<[string, unknown]> => repo.recordInstanceTransition.mock.calls.map((c: unknown[]) => [String(c[2]), c[4]]);
    return { sv, log, rows, userPool, removeContainers, repairRunnerCache, clientFactory };
}

const until = async (ready: () => boolean): Promise<void> => { while (!ready()) await new Promise((r) => setTimeout(r, 2)); };
const spawn = (t: ReturnType<typeof setup>, id = 'a'): Promise<unknown> => t.sv.spawnUserServer('u-1', id, releaseClock.now()).catch((e: Error) => e.message);
const INSTALL = ['띄움 a', '닫음 a', '치움 a', '띄움 a(설치)'];

describe('MCPLifecycleSupervisor — 깨진 캐시를 치운 뒤의 재설치', () => {
    it('상한을 올려 설치를 마치고 닫은 뒤, 그 컨테이너가 없어진 것을 확인하고 원래 상한으로 띄운다 — 크래시로 남기지 않는다', async () => {
        const t = setup({ a: [broken, 'ok', 'ok'] });
        await expect(t.sv.spawnUserServer('u-1', 'a', releaseClock.now())).resolves.toBeDefined();
        expect(t.log).toEqual([...INSTALL, '연결 a(설치)', '닫음 a(설치)', '없앰 a(설치)', '띄움 a', '연결 a']);
        expect(t.rows()).toEqual([['starting', undefined], ['starting', `${MCP_RUNNER_CACHE_REPAIRED_NOTE}: npx=d48a43ed96baaf3a`], ['running', undefined]]);
        const started = t.clientFactory.mock.calls.map(([c]) => c);
        expect(started.map((c) => c.installing)).toEqual([undefined, true, undefined]);
        // 띄울 때마다 다른 ID 고, 실패한 시작과 설치를 저마다의 ID 로 찾는다
        expect(new Set(started.map((c) => c.startId)).size).toBe(3);
        expect(t.repairRunnerCache.mock.calls[0][2].startId).toBe(started[0].startId);
        expect(t.removeContainers.mock.calls.map(([l]) => l)).toEqual([`openmake.startId=${started[1].startId}`]);
        expect(t.userPool.has('u-1', 'a')).toBe(true);
    });

    it.each([['죽으면', closed, 'unknown'], ['시간 초과면', timedOut, 'timeout']])('설치가 %s 다시 띄우지 않고 그 실패를 크래시 1건으로 남긴다', async (_name, failure, code) => {
        const t = setup({ a: [broken, failure] });
        await expect(t.sv.spawnUserServer('u-1', 'a', releaseClock.now())).rejects.toThrow(/MCP 서버에 연결하지 못했습니다/);
        expect(t.log).toEqual([...INSTALL, '닫음 a(설치)', '없앰 a(설치)']);
        expect(t.rows().map(([x]) => x)).toEqual(['starting', 'starting', 'crashed']);
        expect(parseConnectError(String(t.rows()[2][1]))?.code).toBe(code);
    });

    it('한 시작에 한 번만 한다 — 설치한 뒤 또 깨진 캐시로 실패하면 그 실패를 남긴다', async () => {
        const t = setup({ a: [broken, 'ok', broken] });
        await expect(t.sv.spawnUserServer('u-1', 'a', releaseClock.now())).rejects.toThrow();
        expect(t.clientFactory).toHaveBeenCalledTimes(3);
        expect(t.repairRunnerCache).toHaveBeenCalledTimes(1);
        expect(t.rows().filter(([x]) => x === 'crashed')).toHaveLength(1);
    });

    it('깨진 캐시가 아니거나 치우지 못했으면 올려 띄우지 않는다', async () => {
        const other = setup({ a: [closed] });
        await spawn(other);
        expect(other.log).toEqual(['띄움 a', '닫음 a']);
        const inUse = setup({ a: [broken] }, { repaired: false });
        await spawn(inUse);
        expect(inUse.log).toEqual(['띄움 a', '닫음 a', '치움 a']);
    });

    it('올려도 상한이 그대로거나 npx 로 띄우는 서버가 아니면, 치운 뒤 평소대로 다시 띄운다', async () => {
        const plain = ['띄움 a', '닫음 a', '치움 a', '띄움 a', '연결 a'];
        const uvx = setup({ a: [broken, 'ok'] }, { row: { command: 'uvx', args: ['x'] } });
        await spawn(uvx);
        expect(uvx.log).toEqual(plain);
        process.env.MCP_SANDBOX_MEMORY = '2g';
        const same = setup({ a: [broken, 'ok'] });
        await spawn(same);
        expect(same.log).toEqual(plain);
    });

    describe('설치하며 띄운 컨테이너를 없애지 못하면', () => {
        /** `down` 인 동안 없애기가 실패한다 — docker 가 잠깐 답하지 않는 것 */
        const stuck = (plan: Plan) => {
            const docker = { down: true };
            const t = setup(plan, { remove: async () => { if (docker.down) throw new Error('남음'); } });
            return { ...t, docker, started: () => t.clientFactory.mock.calls.length, removed: () => t.removeContainers.mock.calls.map(([l]) => l), installId: () => `openmake.startId=${t.clientFactory.mock.calls[1][0].startId}` };
        };

        it.each([
            ['설치를 마쳤고 캐시가 정상이면', 'ok', ['ok'], 3],
            ['설치가 실패했고 캐시가 여전히 깨졌으면', closed, [broken, 'ok', 'ok'], 5],
        ] as Array<[string, Plan['a'][number], Plan['a'], number]>)('%s: 다음 시작은 그 컨테이너가 없어진 것을 확인하기 전에 아무것도 띄우지 않는다', async (_name, install, next, launched) => {
            const t = stuck({ a: [broken, install, ...next] });
            await expect(t.sv.spawnUserServer('u-1', 'a', releaseClock.now())).rejects.toThrow();
            expect(t.started()).toBe(2);
            await expect(t.sv.spawnUserServer('u-1', 'a', releaseClock.now())).rejects.toThrow(MCP_INSTALL_LEFTOVER_MESSAGE);
            expect(t.started()).toBe(2);
            expect(t.rows().filter(([x]) => x === 'crashed')).toHaveLength(2);
            expect(new Set(t.removed())).toEqual(new Set([t.installId()]));
            t.docker.down = false;
            await expect(t.sv.spawnUserServer('u-1', 'a', releaseClock.now())).resolves.toBeDefined();
            expect(t.started()).toBe(launched);
            // 없어진 것을 확인하면 잊는다 — 그 뒤로는 다시 찾지 않는다
            const asked = t.removed().filter((l) => l === t.installId()).length;
            await t.sv.killUserServer('u-1', 'a');
            await t.sv.spawnUserServer('u-1', 'a', releaseClock.now());
            expect(t.removed().filter((l) => l === t.installId())).toHaveLength(asked);
        });

        it('다른 서버는 그대로 띄우되, 설치는 남은 것이 없어진 뒤에만 한다', async () => {
            const t = stuck({ a: [broken, 'ok'], b: ['ok'], c: [broken, broken, 'ok', 'ok'] });
            await spawn(t);
            await expect(t.sv.spawnUserServer('u-1', 'b', releaseClock.now())).resolves.toBeDefined();
            expect(t.removed()).toHaveLength(1);
            await expect(spawn(t, 'c')).resolves.toMatch(MCP_INSTALL_LEFTOVER_MESSAGE);
            expect(t.log).not.toContain('띄움 c(설치)');
            t.docker.down = false;
            const before = t.log.length;
            await spawn(t, 'c');
            // 이번에는 남은 것을 없앤 뒤 설치까지 마치고 원래 상한으로 띄운다
            expect(t.log.slice(before)).toEqual(['띄움 c', '닫음 c', '치움 c', '없앰 a(설치)', '띄움 c(설치)', '연결 c(설치)', '닫음 c(설치)', '없앰 c(설치)', '띄움 c', '연결 c']);
            expect([t.userPool.has('u-1', 'b'), t.userPool.has('u-1', 'c')]).toEqual([true, true]);
        });

        describe('시간이 지나면', () => {
            const { LEFTOVER_RETRY_MS: RETRY_MS, LEFTOVER_RETRIES: RETRIES } = MCP_INSTALL_RECOVERY;
            /** 재시도 간격보다 훨씬 짧다 — 시작 하나가 끝나기에는 넉넉하다 */
            const SHORT_MS = 1000;
            const pass = (ms: number): Promise<void> => jest.advanceTimersByTimeAsync(ms);
            const spawned = async (t: ReturnType<typeof setup>): Promise<unknown> => { const s = spawn(t); await pass(SHORT_MS); return s; };
            beforeEach(() => { jest.useFakeTimers(); });
            afterEach(() => { jest.useRealTimers(); });

            /** 재시도 타이머가 부른 두 번째 없애기를 `finish` 할 때까지 붙잡아 둔다 — 그사이 다른 것들이 겹치게. 다른 없애기는 실패한다 */
            const held = (works: boolean) => {
                let running = 0, most = 0, release: () => void = () => undefined;
                const calls: string[] = [];
                const t = setup({ a: [broken, 'ok'] }, { remove: async (name) => {
                    calls.push(name);
                    most = Math.max(most, ++running);
                    const second = calls.length === 2;
                    if (second) await new Promise<void>((done) => { release = done; });
                    running -= 1;
                    if (!second || !works) throw new Error('남음');
                } });
                return { t, calls, most: () => most, finish: () => release() };
            };

            it('다음 시작이 없어도 간격마다 다시 없애 본다 — 없어지면 그친다', async () => {
                const t = stuck({ a: [broken, 'ok'] });
                await spawned(t);
                expect([t.removed().length, jest.getTimerCount()]).toEqual([1, 1]);
                await pass(RETRY_MS);
                expect(t.removed()).toHaveLength(2);
                t.docker.down = false;
                await pass(RETRY_MS);
                expect([t.removed().length, jest.getTimerCount()]).toEqual([3, 0]);
            });

            it('정해진 횟수까지만 해 보고, 다 써도 잊지 않는다', async () => {
                const t = stuck({ a: [broken, 'ok'] });
                await spawned(t);
                await pass(RETRY_MS * (RETRIES + 3));
                expect([t.removed().length, jest.getTimerCount()]).toEqual([RETRIES + 1, 0]);
                await expect(spawned(t)).resolves.toMatch(MCP_INSTALL_LEFTOVER_MESSAGE);
            });

            it('앱이 종료할 때 한 번 더 없애고, 그 뒤로는 예약하지 않는다', async () => {
                const t = stuck({ a: [broken, 'ok'] });
                await spawned(t);
                await t.sv.shutdownAll();
                expect([t.removed().length, jest.getTimerCount()]).toEqual([2, 0]);
            });

            it('다시 없애 보는 중에 종료하면 그것이 끝나기를 기다린다', async () => {
                const { t, calls, finish } = held(true);
                await spawned(t);
                await pass(RETRY_MS);
                let ended = false;
                const down = t.sv.shutdownAll().finally(() => { ended = true; });
                await pass(SHORT_MS);
                expect([calls.length, ended]).toEqual([2, false]);
                finish();
                await down;
                expect([calls.length, jest.getTimerCount()]).toEqual([2, 0]);
            });

            it.each([
                ['없앴으면 그 한 번으로 끝난다', true, 2],
                ['못 없앴으면 종료하며 한 번만 더 해 본다', false, 3],
            ])('다시 없애 보는 동안 다음 시작과 종료가 겹쳐도 함께 기다린다 — %s', async (_name, works, total) => {
                const { t, calls, most, finish } = held(works);
                await spawned(t);
                await pass(RETRY_MS);
                const ended: string[] = [];
                const next = spawn(t).finally(() => ended.push('시작'));
                await pass(SHORT_MS);
                const down = t.sv.shutdownAll().finally(() => ended.push('종료'));
                await pass(SHORT_MS);
                // 없애기가 끝나지 않았으므로 둘 다 기다리고, 따로 없애지도 않는다
                expect([calls.length, ended]).toEqual([2, []]);
                finish();
                // 기다리던 시작은 없애기의 결과와 상관없이 종료 때문에 멈춘다
                await expect(next).resolves.toBe('서버 시작을 멈췄습니다: a');
                await down;
                expect(ended).toEqual(['시작', '종료']);
                expect([calls, most(), jest.getTimerCount()]).toEqual([Array(total).fill('a(설치)'), 1, 0]);
                expect(t.clientFactory).toHaveBeenCalledTimes(2);
            });
        });
    });

    it('돌고 있는 설치는 같은 서버를 띄우는 다른 시작이 건드리지 않는다', async () => {
        const owner = { user_id: 'u-1' };
        const t = setup({ a: [broken, 'hang', 'ok'] }, { row: owner });
        const first = spawn(t);
        await until(() => t.log.includes('띄움 a(설치)'));
        owner.user_id = 'u-2';
        await t.sv.spawnUserServer('u-2', 'a', releaseClock.now());
        expect(t.removeContainers).not.toHaveBeenCalled();
        await new Promise((r) => setTimeout(r, 10));
        await t.sv.killUserServer('u-1', 'a');
        await first;
    });

    it('여러 서버가 함께 해도 설치는 하나씩 한다 — 앞 설치가 실패해도 다음은 한다', async () => {
        const t = setup({ a: [broken, closed], b: [broken, 'ok', 'ok'], c: [broken, 'ok', 'ok'] });
        await Promise.all(['a', 'b', 'c'].map((id) => spawn(t, id)));
        const installs = t.log.filter((l) => l.includes('(설치)') && /^(띄움|닫음)/.test(l));
        expect(installs).toEqual(['a', 'b', 'c'].flatMap((id) => [`띄움 ${id}(설치)`, `닫음 ${id}(설치)`]));
        expect(['a', 'b', 'c'].map((id) => t.userPool.has('u-1', id))).toEqual([false, true, true]);
    });

    it('설치하는 중에 멈추면 설치도 닫고 없애며, 다시 띄우지 않고 크래시로 남기지 않는다', async () => {
        const t = setup({ a: [broken, 'hang'] });
        const spawned = spawn(t);
        await until(() => t.log.includes('띄움 a(설치)'));
        await new Promise((r) => setTimeout(r, 10));
        await t.sv.killUserServer('u-1', 'a');
        await expect(spawned).resolves.toMatch(/서버 시작을 멈췄습니다/);
        expect(t.log).toContain('없앰 a(설치)');
        expect(t.clientFactory).toHaveBeenCalledTimes(2);
        expect(t.rows().map(([x]) => x)).not.toContain('crashed');
    });

    it('차례를 기다리는 서버는 멈추면 앞 설치를 기다리지 않고 끝나고, 차례가 와도 띄우지 않는다', async () => {
        const t = setup({ a: [broken, 'hang'], b: [broken, 'ok'] });
        const a = spawn(t);
        await until(() => t.log.includes('띄움 a(설치)'));
        const b = spawn(t, 'b');
        await until(() => t.log.includes('치움 b'));
        await new Promise((r) => setTimeout(r, 10));
        await t.sv.killUserServer('u-1', 'b');
        await expect(b).resolves.toMatch(/서버 시작을 멈췄습니다/);
        await t.sv.killUserServer('u-1', 'a');
        await a;
        await new Promise((r) => setTimeout(r, 10));
        expect(t.log).not.toContain('띄움 b(설치)');
    });

    it.each(['치우는', '설치하는'])('%s 사이에 앱이 종료하면 크래시로 남기지 않는다', async (when) => {
        const t = setup({ a: [broken, 'hang'] });
        let answer: () => void = () => undefined;
        if (when === '치우는') {
            const waiting = new Promise<void>((r) => { answer = r; });
            t.repairRunnerCache.mockImplementation(async () => { await waiting; return { repaired: false, reason: 'failed' }; });
        }
        const spawned = spawn(t);
        await until(() => (when === '치우는' ? t.repairRunnerCache.mock.calls.length > 0 : t.log.includes('띄움 a(설치)')));
        await new Promise((r) => setTimeout(r, 10));
        const shutdown = t.sv.shutdownAll();
        expect(t.repairRunnerCache.mock.calls[0][2].stopped()).toBe(true);
        answer();
        await expect(spawned).resolves.toMatch(/서버 시작을 멈췄습니다/);
        await shutdown;
        expect(t.rows().map(([x]) => x)).not.toContain('crashed');
    });

    it('연결된 순간에 앱이 종료 중이면 풀에 넣지 않고 닫는다', async () => {
        const t = setup({ a: ['ok'] });
        const spawned = spawn(t);
        await until(() => t.log.includes('띄움 a'));
        beginMcpShutdown();
        await expect(spawned).resolves.toMatch(/서버 시작을 멈췄습니다/);
        expect([t.userPool.has('u-1', 'a'), t.log.includes('닫음 a')]).toEqual([false, true]);
    });
});

describe('시작 중이라는 상태', () => {
    const phase = (t: ReturnType<typeof setup>, id: string, userId = 'u-1') => t.sv.getStarting(userId, id)?.phase;

    it('처음 시작 → 설치 → 차례를 기다리는 서버를 구별하고, 끝나면 없어진다', async () => {
        const t = setup({ a: ['hang'], b: [broken, 'hang'], c: [broken, 'ok', 'ok'] });
        expect(phase(t, 'a')).toBeUndefined();
        const before = Date.now();
        const a = spawn(t, 'a');
        await until(() => phase(t, 'a') === 'starting');
        expect(Date.parse(String(t.sv.getStarting('u-1', 'a')?.startedAt))).toBeGreaterThanOrEqual(before);
        expect(phase(t, 'a', 'u-2')).toBeUndefined();
        const b = spawn(t, 'b');
        await until(() => t.log.includes('띄움 b(설치)'));
        const c = spawn(t, 'c');
        await until(() => t.log.includes('치움 c'));
        await until(() => phase(t, 'c') === 'waiting_install');
        expect([phase(t, 'a'), phase(t, 'b')]).toEqual(['starting', 'installing']);

        // 멈추는 중인 시작은 시작 중이 아니다
        const stopped = t.sv.killUserServer('u-1', 'b');
        expect(phase(t, 'b')).toBeUndefined();
        await Promise.all([stopped, b, c]);
        expect(phase(t, 'c')).toBeUndefined();
        await t.sv.killUserServer('u-1', 'a');
        await a;
    });
});
