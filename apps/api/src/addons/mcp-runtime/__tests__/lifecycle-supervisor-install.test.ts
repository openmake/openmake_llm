/**
 * 설치하다 메모리 상한에 걸려 죽은 서버 — 상한을 올려 한 번 띄워 설치를 마치고 닫은 뒤, 원래 상한으로 다시 띄운다.
 * 새 판으로 올릴 때 옛 판의 npm 캐시가 있으면 설치가 1.5GB 까지 쓴다(agentdb·ruflo·agentic-flow 실측) — 평소 상한에서는 몇 번을 띄워도 죽는다.
 */
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

import { MCPLifecycleSupervisor, type ServerSpawnConfig } from '../lifecycle-supervisor';
import { UserMCPPool } from '../user-pool';
import { withStderrCause } from '../connect-error';
import { MCP_INSTALL_FINISHED_NOTE, MCP_INSTALL_TIMED_OUT_NOTE, npxInstallEntry } from '../install-recovery';
import { beginMcpShutdown, resetMcpShutdownForTest } from '../shutdown-state';

afterEach(() => resetMcpShutdownForTest());

const row = (id: string, over: Record<string, unknown> = {}) => ({
    id, user_id: 'u-1', name: id, transport_type: 'stdio' as const, command: 'npx', args: ['-y', 'ruflo@3.88.29'], env: {}, url: null,
    visibility: 'user_private' as const, catalog_template_id: null, auto_spawn: true, enabled: true, created_at: '', updated_at: '', lifecycle: 'per_session', ...over,
});
const closed = (): unknown => new Error('MCP error -32000: Connection closed');
const timedOut = (): unknown => new Error('MCP error -32001: Request timed out');
const broken = (): unknown => withStderrCause(closed(), 'npm error path /home/node/.cache/npm/_npx/d48a43ed96baaf3a/package.json\nnpm error enoent ENOENT: no such file or directory');

type Plan = Record<string, Array<(() => unknown) | 'ok' | 'hang'>>;

/** 서버마다 띄운 순서대로 연결 결과를 정한다. 일어난 일을 순서대로 적는다 */
function setup(plan: Plan, over: { oom?: boolean | (() => Promise<boolean>); row?: Record<string, unknown>; clear?: () => Promise<boolean>; remove?: () => Promise<void> } = {}) {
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
    const ranOutOfMemory = jest.fn(async (_startId: string, _since: number): Promise<boolean> => (typeof over.oom === 'function' ? over.oom() : over.oom ?? true));
    const clearInterruptedInstall = jest.fn(async (id: string, _entry: string, _stopped: () => boolean): Promise<boolean> => { log.push(`치움 ${id}`); return over.clear ? over.clear() : true; });
    const removeContainers = jest.fn(async (label: string) => { log.push(`없앰 ${starts.get(label)}`); await over.remove?.(); });
    const repairRunnerCache = jest.fn(async () => ({ repaired: true as const, entry: 'd48a43ed96baaf3a' }));
    const userPool = new UserMCPPool();
    const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: clientFactory as never, repairRunnerCache, installSteps: { ranOutOfMemory, clearInterruptedInstall, removeContainers } });
    const rows = (): Array<[string, unknown]> => repo.recordInstanceTransition.mock.calls.map((c: unknown[]) => [String(c[2]), c[4]]);
    return { sv, log, rows, userPool, ranOutOfMemory, clearInterruptedInstall, removeContainers, repairRunnerCache, clientFactory };
}

describe('MCPLifecycleSupervisor — 설치하다 메모리가 모자란 서버', () => {
    it.each([['죽음', closed], ['시간 초과', timedOut]])('%s: 상한을 올려 설치를 마치고 닫은 뒤, 원래 상한으로 다시 띄운다 — 크래시로 남기지 않는다', async (_name, failure) => {
        const t = setup({ a: [failure, 'ok', 'ok'] });
        const before = Date.now();
        await expect(t.sv.spawnUserServer('u-1', 'a')).resolves.toBeDefined();
        expect(t.log).toEqual(['띄움 a', '닫음 a', '없앰 설치', '없앰 a', '치움 a', '띄움 a(설치)', '연결 a(설치)', '닫음 a(설치)', '없앰 a(설치)', '띄움 a', '연결 a']);
        expect(t.rows()).toEqual([['starting', undefined], ['starting', MCP_INSTALL_FINISHED_NOTE], ['running', undefined]]);
        expect(t.ranOutOfMemory).toHaveBeenCalledWith(t.clientFactory.mock.calls[0][0].startId, expect.any(Number));
        // 띄울 때마다 다른 ID 다
        expect(new Set(t.clientFactory.mock.calls.map(([c]) => c.startId)).size).toBe(3);
        expect(t.ranOutOfMemory.mock.calls[0][1]).toBeGreaterThanOrEqual(before);
        expect(t.userPool.has('u-1', 'a')).toBe(true);
    });

    it('상한을 올려도 못 띄우면 처음 실패를 크래시 1건으로 남기고 끝낸다', async () => {
        const t = setup({ a: [closed, closed] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).rejects.toThrow(/MCP 서버에 연결하지 못했습니다/);
        expect(t.log).toEqual(['띄움 a', '닫음 a', '없앰 설치', '없앰 a', '치움 a', '띄움 a(설치)', '닫음 a(설치)', '없앰 a(설치)']);
        expect(t.rows().map(([s]) => s)).toEqual(['starting', 'crashed']);
    });

    it('상한을 올린 시작이 시간 초과면 원래 상한으로 이어서 띄운다 — 설치는 끝났고 첫 준비가 느린 서버가 있다', async () => {
        const t = setup({ a: [closed, timedOut, 'ok'] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).resolves.toBeDefined();
        expect(t.log).toEqual(['띄움 a', '닫음 a', '없앰 설치', '없앰 a', '치움 a', '띄움 a(설치)', '닫음 a(설치)', '없앰 a(설치)', '띄움 a', '연결 a']);
        expect(t.rows()).toEqual([['starting', undefined], ['starting', MCP_INSTALL_TIMED_OUT_NOTE], ['running', undefined]]);
    });

    it('설치를 마쳤는데도 메모리가 모자라면 한 번으로 끝낸다 — 서버가 원래 그만큼 쓴다', async () => {
        const t = setup({ a: [closed, 'ok', closed] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).rejects.toThrow();
        expect(t.clientFactory).toHaveBeenCalledTimes(3);
        expect(t.clearInterruptedInstall).toHaveBeenCalledTimes(1);
        expect(t.rows().map(([s]) => s)).toEqual(['starting', 'starting', 'crashed']);
    });

    it('메모리 때문이 아니거나, 우리가 띄우지 않는 원격 서버면 하지 않는다', async () => {
        const other = setup({ a: [closed] }, { oom: false });
        await expect(other.sv.spawnUserServer('u-1', 'a')).rejects.toThrow();
        expect(other.log).toEqual(['띄움 a', '닫음 a']);
        const remote = setup({ a: [timedOut] }, { row: { transport_type: 'streamable-http', command: null, url: 'https://r.example' } });
        await expect(remote.sv.spawnUserServer('u-1', 'a')).rejects.toThrow();
        expect(remote.ranOutOfMemory).not.toHaveBeenCalled();
        const refused = setup({ a: [() => new Error('사용자 MCP 서버는 격리 없이 실행하지 않습니다')] });
        await expect(refused.sv.spawnUserServer('u-1', 'a')).rejects.toThrow();
        expect(refused.ranOutOfMemory).not.toHaveBeenCalled();
    });

    // 없애는 차례: 앞 설치의 것 → 실패한 시작의 것 → (설치) → 이번 설치의 것
    it.each([
        [1, ['띄움 a', '닫음 a', '없앰 설치']],
        [2, ['띄움 a', '닫음 a', '없앰 설치', '없앰 a']],
        [3, ['띄움 a', '닫음 a', '없앰 설치', '없앰 a', '치움 a', '띄움 a(설치)', '연결 a(설치)', '닫음 a(설치)', '없앰 a(설치)']],
    ])('%i번째 컨테이너를 없애지 못하면 거기서 그만둔다 — 남은 것과 함께 띄우지 않는다', async (nth, log) => {
        let calls = 0;
        const t = setup({ a: [closed, 'ok'] }, { remove: async () => { calls += 1; if (calls === nth) throw new Error('남음'); } });
        await expect(t.sv.spawnUserServer('u-1', 'a')).rejects.toThrow(/MCP 서버에 연결하지 못했습니다/);
        expect(t.log).toEqual(log);
        expect(t.rows().map(([s]) => s)).toEqual(['starting', 'crashed']);
    });

    it.each([
        ['끊긴 설치가 아니거나 다른 컨테이너가 쓰고 있으면', () => Promise.resolve(false)],
        ['치웠는지 알 수 없으면', () => Promise.reject(new Error('boom'))],
    ])('%s 설치하지 않고 처음 실패를 크래시로 남긴다', async (_name, clear) => {
        const t = setup({ a: [closed, 'ok'] }, { clear });
        await expect(t.sv.spawnUserServer('u-1', 'a')).rejects.toThrow(/MCP 서버에 연결하지 못했습니다/);
        expect(t.log).toEqual(['띄움 a', '닫음 a', '없앰 설치', '없앰 a', '치움 a']);
        expect(t.clearInterruptedInstall).toHaveBeenCalledWith('a', npxInstallEntry('npx', ['-y', 'ruflo@3.88.29']), expect.any(Function));
        expect(t.rows().map(([x]) => x)).toEqual(['starting', 'crashed']);
    });

    it.each([['uvx', ['mcp-server-fetch']], ['node', ['server.js']]])('%s 서버는 메모리에 걸렸는지 묻지도 않는다', async (command, args) => {
        const t = setup({ a: [closed] }, { row: { command, args } });
        await expect(t.sv.spawnUserServer('u-1', 'a')).rejects.toThrow();
        expect(t.ranOutOfMemory).not.toHaveBeenCalled();
        expect(t.log).toEqual(['띄움 a', '닫음 a']);
    });

    it('컨테이너를 없애는 사이에 멈추면 아무것도 지우지 않는다', async () => {
        let removed: () => void = () => undefined;
        const waiting = new Promise<void>((r) => { removed = r; });
        const t = setup({ a: [closed] }, { remove: () => waiting });
        const spawned = t.sv.spawnUserServer('u-1', 'a').catch((e: Error) => e.message);
        while (!t.log.includes('없앰 설치')) await new Promise((r) => setTimeout(r, 2));
        const killed = t.sv.killUserServer('u-1', 'a');
        removed();
        await killed;
        await expect(spawned).resolves.toMatch(/서버 시작을 멈췄습니다/);
        expect(t.clearInterruptedInstall).not.toHaveBeenCalled();
        expect(t.clientFactory).toHaveBeenCalledTimes(1);
    });

    it('연결된 순간에 앱이 종료 중이면 풀에 넣지 않고 닫는다', async () => {
        const t = setup({ a: ['ok'] });
        const spawned = t.sv.spawnUserServer('u-1', 'a').catch((e: Error) => e.message);
        while (!t.log.includes('띄움 a')) await new Promise((r) => setTimeout(r, 1));
        beginMcpShutdown();
        await expect(spawned).resolves.toMatch(/서버 시작을 멈췄습니다/);
        expect([t.userPool.has('u-1', 'a'), t.log.includes('닫음 a')]).toEqual([false, true]);
    });

    it('깨진 캐시를 치운 뒤의 재설치가 메모리에 걸려도 이어서 고친다', async () => {
        const t = setup({ a: [broken, closed, 'ok', 'ok'] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).resolves.toBeDefined();
        expect(t.rows().map(([s]) => s)).toEqual(['starting', 'starting', 'starting', 'running']);
    });

    it('여러 서버가 함께 죽어도 설치는 하나씩 한다 — 앞 설치가 실패해도 다음은 한다', async () => {
        const t = setup({ a: [closed, closed], b: [closed, 'ok', 'ok'], c: [closed, 'ok', 'ok'] });
        await Promise.allSettled(['a', 'b', 'c'].map((id) => t.sv.spawnUserServer('u-1', id)));
        const installs = t.log.filter((l) => l.includes('(설치)') && /^(띄움|닫음)/.test(l));
        expect(installs).toEqual(['a', 'b', 'c'].flatMap((id) => [`띄움 ${id}(설치)`, `닫음 ${id}(설치)`]));
        expect(['a', 'b', 'c'].map((id) => t.userPool.has('u-1', id))).toEqual([false, true, true]);
    });

    it('설치하는 중에 멈추면 설치도 닫고, 다시 띄우지 않으며 크래시로 남기지 않는다', async () => {
        const t = setup({ a: [closed, 'hang'] });
        const spawned = t.sv.spawnUserServer('u-1', 'a').catch((e: Error) => e.message);
        while (!t.log.includes('띄움 a(설치)')) await new Promise((r) => setTimeout(r, 2));
        await new Promise((r) => setTimeout(r, 10));
        await t.sv.killUserServer('u-1', 'a');
        await expect(spawned).resolves.toMatch(/서버 시작을 멈췄습니다/);
        expect(t.log).toContain('닫음 a(설치)');
        expect(t.clientFactory).toHaveBeenCalledTimes(2);
        expect(t.rows().map(([s]) => s)).not.toContain('crashed');
    });

    it('같은 서버를 쓰는 다른 사용자의 컨테이너는 묻지도 없애지도 않는다', async () => {
        const owner = { user_id: 'u-1' };
        const t = setup({ a: ['ok', closed, 'ok', 'ok'] }, { row: owner });
        await t.sv.spawnUserServer('u-1', 'a');
        owner.user_id = 'u-2';
        await t.sv.spawnUserServer('u-2', 'a');
        const [other, failed] = t.clientFactory.mock.calls.map(([c]) => c);
        expect([other.user_id, failed.user_id]).toEqual(['u-1', 'u-2']);
        expect(t.ranOutOfMemory.mock.calls.map(([id]) => id)).toEqual([failed.startId]);
        const install = t.clientFactory.mock.calls[2][0];
        expect(install.installing).toBe(true);
        expect(t.removeContainers.mock.calls.map(([l]) => l)).toEqual(['openmake.installing=true', `openmake.startId=${failed.startId}`, `openmake.startId=${install.startId}`]);
    });

    it.each([
        ['메모리 기록을 읽는 중', closed, 'oom'],
        ['깨진 캐시를 치우는 중', broken, 'cache'],
    ])('%s에 앱이 종료하면 크래시로 남기지 않는다', async (_name, failure, step) => {
        let answer: () => void = () => undefined;
        const waiting = new Promise<void>((r) => { answer = r; });
        const t = setup({ a: [failure] }, { oom: async () => { await waiting; return false; } });
        t.repairRunnerCache.mockImplementation(async () => { await waiting; return { repaired: false, reason: 'failed' } as never; });
        const spawned = t.sv.spawnUserServer('u-1', 'a').catch((e: Error) => e.message);
        const asked = step === 'oom' ? t.ranOutOfMemory : t.repairRunnerCache;
        while (asked.mock.calls.length === 0) await new Promise((r) => setTimeout(r, 2));
        const shutdown = t.sv.shutdownAll();
        answer();
        await expect(spawned).resolves.toMatch(/서버 시작을 멈췄습니다/);
        await shutdown;
        expect(t.rows().map(([s]) => s)).toEqual(['starting']);
        expect(t.clientFactory).toHaveBeenCalledTimes(1);
    });

    it('차례를 기다리는 중에 멈추면 앞 설치를 기다리지 않고 바로 끝나고, 설치를 시작하지 않는다', async () => {
        const t = setup({ a: [closed, 'hang'], b: [closed, 'ok'] });
        const a = t.sv.spawnUserServer('u-1', 'a').catch(() => undefined);
        while (!t.log.includes('띄움 a(설치)')) await new Promise((r) => setTimeout(r, 2));
        const b = t.sv.spawnUserServer('u-1', 'b').catch((e: Error) => e.message);
        while (!t.log.includes('닫음 b')) await new Promise((r) => setTimeout(r, 2));
        await new Promise((r) => setTimeout(r, 10));
        // a 의 설치는 아직 끝나지 않았다
        await t.sv.killUserServer('u-1', 'b');
        await expect(b).resolves.toMatch(/서버 시작을 멈췄습니다/);
        expect(t.log).not.toContain('닫음 a(설치)');
        await t.sv.killUserServer('u-1', 'a');
        await a;
        await new Promise((r) => setTimeout(r, 10));
        expect(t.log).not.toContain('띄움 b(설치)');
    });
});
