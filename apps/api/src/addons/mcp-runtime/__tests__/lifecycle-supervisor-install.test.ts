/**
 * 깨진 npx 캐시를 치운 뒤의 재설치 — 상한을 올려 한 번 띄워 설치를 마치고 닫은 뒤, 원래 상한으로 띄운다.
 * 설치가 1.5GB 까지 쓰는 서버가 있다(agentdb·ruflo·agentic-flow 실측) — 평소 상한으로는 치워도 다시 끊긴다.
 */
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

import { MCPLifecycleSupervisor, type ServerSpawnConfig } from '../lifecycle-supervisor';
import { UserMCPPool } from '../user-pool';
import { parseConnectError, withStderrCause } from '../connect-error';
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
    const starts = new Map<string, string>([['openmake.installing=true', '설치']]);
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
const spawn = (t: ReturnType<typeof setup>, id = 'a'): Promise<unknown> => t.sv.spawnUserServer('u-1', id).catch((e: Error) => e.message);
const INSTALL = ['띄움 a', '닫음 a', '치움 a', '없앰 설치', '띄움 a(설치)'];

describe('MCPLifecycleSupervisor — 깨진 캐시를 치운 뒤의 재설치', () => {
    it('상한을 올려 설치를 마치고 닫은 뒤, 그 컨테이너가 없어진 것을 확인하고 원래 상한으로 띄운다 — 크래시로 남기지 않는다', async () => {
        const t = setup({ a: [broken, 'ok', 'ok'] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).resolves.toBeDefined();
        expect(t.log).toEqual([...INSTALL, '연결 a(설치)', '닫음 a(설치)', '없앰 a(설치)', '띄움 a', '연결 a']);
        expect(t.rows()).toEqual([['starting', undefined], ['starting', `${MCP_RUNNER_CACHE_REPAIRED_NOTE}: npx=d48a43ed96baaf3a`], ['running', undefined]]);
        const started = t.clientFactory.mock.calls.map(([c]) => c);
        expect(started.map((c) => c.installing)).toEqual([undefined, true, undefined]);
        // 띄울 때마다 다른 ID 고, 실패한 시작과 설치를 저마다의 ID 로 찾는다
        expect(new Set(started.map((c) => c.startId)).size).toBe(3);
        expect(t.repairRunnerCache.mock.calls[0][2].startId).toBe(started[0].startId);
        expect(t.removeContainers.mock.calls.map(([l]) => l)).toEqual(['openmake.installing=true', `openmake.startId=${started[1].startId}`]);
        expect(t.userPool.has('u-1', 'a')).toBe(true);
    });

    it.each([['죽으면', closed, 'unknown'], ['시간 초과면', timedOut, 'timeout']])('설치가 %s 다시 띄우지 않고 그 실패를 크래시 1건으로 남긴다', async (_name, failure, code) => {
        const t = setup({ a: [broken, failure] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).rejects.toThrow(/MCP 서버에 연결하지 못했습니다/);
        expect(t.log).toEqual([...INSTALL, '닫음 a(설치)', '없앰 a(설치)']);
        expect(t.rows().map(([x]) => x)).toEqual(['starting', 'starting', 'crashed']);
        expect(parseConnectError(String(t.rows()[2][1]))?.code).toBe(code);
    });

    it('한 시작에 한 번만 한다 — 설치한 뒤 또 깨진 캐시로 실패하면 그 실패를 남긴다', async () => {
        const t = setup({ a: [broken, 'ok', broken] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).rejects.toThrow();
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

    it('앞 설치의 컨테이너를 없애지 못하면 설치하지 않고, 이번 설치의 것을 없애지 못하면 다시 띄우지 않는다', async () => {
        for (const [stuck, launched] of [['설치', 1], ['a(설치)', 2]] as const) {
            const t = setup({ a: [broken, 'ok', 'ok'] }, { remove: async (name) => { if (name === stuck) throw new Error('남음'); } });
            await expect(t.sv.spawnUserServer('u-1', 'a')).rejects.toThrow();
            expect(t.clientFactory).toHaveBeenCalledTimes(launched);
            expect(t.rows().map(([x]) => x)).toEqual(['starting', 'starting', 'crashed']);
        }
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
