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
import { MCP_INSTALL_FINISHED_NOTE, MCP_INSTALL_TIMED_OUT_NOTE } from '../install-recovery';
import { resetMcpShutdownForTest } from '../shutdown-state';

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
function setup(plan: Plan, over: { oom?: boolean; row?: Record<string, unknown>; clear?: () => Promise<void>; remove?: () => Promise<void> } = {}) {
    const log: string[] = [];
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
    const ranOutOfMemory = jest.fn(async (_id: string, _since: number): Promise<boolean> => over.oom ?? true);
    const clearUnfinishedInstalls = jest.fn(async (id: string) => { log.push(`치움 ${id}`); await over.clear?.(); });
    const removeInstallContainers = jest.fn(async () => { log.push('없앰'); await over.remove?.(); });
    const repairRunnerCache = jest.fn(async () => ({ repaired: true as const, entry: 'd48a43ed96baaf3a' }));
    const userPool = new UserMCPPool();
    const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: clientFactory as never, repairRunnerCache, installSteps: { ranOutOfMemory, clearUnfinishedInstalls, removeInstallContainers } });
    const rows = (): Array<[string, unknown]> => repo.recordInstanceTransition.mock.calls.map((c: unknown[]) => [String(c[2]), c[4]]);
    return { sv, log, rows, userPool, ranOutOfMemory, clearUnfinishedInstalls, clientFactory };
}

describe('MCPLifecycleSupervisor — 설치하다 메모리가 모자란 서버', () => {
    it.each([['죽음', closed], ['시간 초과', timedOut]])('%s: 상한을 올려 설치를 마치고 닫은 뒤, 원래 상한으로 다시 띄운다 — 크래시로 남기지 않는다', async (_name, failure) => {
        const t = setup({ a: [failure, 'ok', 'ok'] });
        const before = Date.now();
        await expect(t.sv.spawnUserServer('u-1', 'a')).resolves.toBeDefined();
        expect(t.log).toEqual(['띄움 a', '닫음 a', '없앰', '치움 a', '띄움 a(설치)', '연결 a(설치)', '닫음 a(설치)', '없앰', '띄움 a', '연결 a']);
        expect(t.rows()).toEqual([['starting', undefined], ['starting', MCP_INSTALL_FINISHED_NOTE], ['running', undefined]]);
        expect(t.ranOutOfMemory).toHaveBeenCalledWith('a', expect.any(Number));
        expect(t.ranOutOfMemory.mock.calls[0][1]).toBeGreaterThanOrEqual(before);
        expect(t.userPool.has('u-1', 'a')).toBe(true);
    });

    it('상한을 올려도 못 띄우면 처음 실패를 크래시 1건으로 남기고 끝낸다', async () => {
        const t = setup({ a: [closed, closed] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).rejects.toThrow(/MCP 서버에 연결하지 못했습니다/);
        expect(t.log).toEqual(['띄움 a', '닫음 a', '없앰', '치움 a', '띄움 a(설치)', '닫음 a(설치)', '없앰']);
        expect(t.rows().map(([s]) => s)).toEqual(['starting', 'crashed']);
    });

    it('상한을 올린 시작이 시간 초과면 원래 상한으로 이어서 띄운다 — 설치는 끝났고 첫 준비가 느린 서버가 있다', async () => {
        const t = setup({ a: [closed, timedOut, 'ok'] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).resolves.toBeDefined();
        expect(t.log).toEqual(['띄움 a', '닫음 a', '없앰', '치움 a', '띄움 a(설치)', '닫음 a(설치)', '없앰', '띄움 a', '연결 a']);
        expect(t.rows()).toEqual([['starting', undefined], ['starting', MCP_INSTALL_TIMED_OUT_NOTE], ['running', undefined]]);
    });

    it('설치를 마쳤는데도 메모리가 모자라면 한 번으로 끝낸다 — 서버가 원래 그만큼 쓴다', async () => {
        const t = setup({ a: [closed, 'ok', closed] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).rejects.toThrow();
        expect(t.clientFactory).toHaveBeenCalledTimes(3);
        expect(t.clearUnfinishedInstalls).toHaveBeenCalledTimes(1);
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

    it('앞서 띄운 설치 컨테이너가 남아 있으면 새로 설치하지 않고, 설치한 것이 남으면 다시 띄우지 않는다', async () => {
        const before = setup({ a: [closed] }, { remove: () => Promise.reject(new Error('남음')) });
        await expect(before.sv.spawnUserServer('u-1', 'a')).rejects.toThrow(/MCP 서버에 연결하지 못했습니다/);
        expect(before.log).toEqual(['띄움 a', '닫음 a', '없앰']);
        let calls = 0;
        const after = setup({ a: [closed, 'ok'] }, { remove: async () => { calls += 1; if (calls === 2) throw new Error('남음'); } });
        await expect(after.sv.spawnUserServer('u-1', 'a')).rejects.toThrow(/MCP 서버에 연결하지 못했습니다/);
        expect(after.log.slice(-2)).toEqual(['닫음 a(설치)', '없앰']);
        expect(after.rows().map(([s]) => s)).toEqual(['starting', 'crashed']);
    });

    it('치우지 못해도 설치는 해 본다', async () => {
        const t = setup({ a: [closed, 'ok', 'ok'] }, { clear: () => Promise.reject(new Error('boom')) });
        await expect(t.sv.spawnUserServer('u-1', 'a')).resolves.toBeDefined();
    });

    it('깨진 캐시를 치운 뒤의 재설치가 메모리에 걸려도 이어서 고친다', async () => {
        const t = setup({ a: [broken, closed, 'ok', 'ok'] });
        await expect(t.sv.spawnUserServer('u-1', 'a')).resolves.toBeDefined();
        expect(t.rows().map(([s]) => s)).toEqual(['starting', 'starting', 'starting', 'running']);
    });

    it('여러 서버가 함께 죽어도 설치는 하나씩 한다 — 앞 설치가 실패해도 다음은 한다', async () => {
        const t = setup({ a: [closed, closed], b: [closed, 'ok', 'ok'], c: [closed, 'ok', 'ok'] });
        await Promise.allSettled(['a', 'b', 'c'].map((id) => t.sv.spawnUserServer('u-1', id)));
        const installs = t.log.filter((l) => l.includes('(설치)') && !l.startsWith('연결'));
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
