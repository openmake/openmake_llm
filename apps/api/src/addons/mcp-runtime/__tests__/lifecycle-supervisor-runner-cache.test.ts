/**
 * 깨진 실행기(npx) 캐시 — 감독기는 그 폴더만 치우고 같은 연결 시도 안에서 **한 번만** 다시 띄운다 (2026-12-20).
 * 또 실패하면 실패로 남기되, 목록의 원인(last_error → connectionErrorCode)이 깨진 캐시임을 드러낸다.
 */
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

import { MCPLifecycleSupervisor } from '../lifecycle-supervisor';
import { UserMCPPool } from '../user-pool';
import { parseConnectError, withStderrCause } from '../connect-error';
import type { RunnerCacheRepairOutcome } from '../runner-cache-repair';

const row = {
    id: 's-dc', user_id: 'u-1', name: 'desktop-commander', transport_type: 'stdio', command: 'npx', args: ['-y', '@example/desktop-tools@0.3.7'],
    env: {}, url: null, visibility: 'user_private', catalog_template_id: null, auto_spawn: true, enabled: true,
    created_at: '', updated_at: '', lifecycle: 'per_session',
};

const broken = (): unknown => withStderrCause(
    new Error('MCP error -32000: Connection closed'),
    'npm error path /home/node/.cache/npm/_npx/d48a43ed96baaf3a/package.json\nnpm error enoent Could not read package.json: Error: ENOENT: no such file or directory',
);
const otherExit = (): unknown => withStderrCause(new Error('MCP error -32000: Connection closed'), "Error: Cannot find module '/app/index.js'");

function mkRepo() {
    return {
        listUserServers: jest.fn().mockResolvedValue([row]),
        getServerById: jest.fn().mockResolvedValue(row),
        decryptEnvForSpawn: jest.fn().mockResolvedValue({}),
        recordInstanceTransition: jest.fn().mockResolvedValue(undefined),
        recordToolsRefreshed: jest.fn().mockResolvedValue(undefined),
        getCatalogToolAllowlist: jest.fn().mockResolvedValue(null),
        listAutoSpawnUserIds: jest.fn().mockResolvedValue([]),
        closeOrphanInstances: jest.fn().mockResolvedValue(0),
    };
}

/** 만든 순서대로 connect 결과를 정한다 — 오류를 주면 그 오류로 실패 */
function mkFactory(plan: Array<() => unknown>) {
    return jest.fn().mockImplementation(() => {
        const fail = plan.shift();
        return {
            connect: jest.fn(() => (fail ? Promise.reject(fail()) : Promise.resolve())),
            disconnect: jest.fn().mockResolvedValue(undefined),
            listTools: jest.fn().mockResolvedValue({ tools: [] }),
            callTool: jest.fn(),
            on: jest.fn(),
            getPid: jest.fn().mockReturnValue(777),
            getStatus: jest.fn().mockReturnValue({ status: 'connected' }),
        };
    });
}

const rows = (repo: ReturnType<typeof mkRepo>): Array<[string, string | undefined]> =>
    repo.recordInstanceTransition.mock.calls.map((c: unknown[]) => [String(c[2]), c[4] === undefined ? undefined : String(c[4])]);
const lastErrorCode = (repo: ReturnType<typeof mkRepo>): string | undefined => {
    const last = repo.recordInstanceTransition.mock.calls.at(-1) as unknown[];
    return last[2] === 'crashed' ? parseConnectError(String(last[4]))?.code : undefined;
};

describe('MCPLifecycleSupervisor — 깨진 실행기 캐시', () => {
    it('치우고 한 번 다시 띄워 붙는다 — 실패 한 줄(원인 broken_runner_cache) 뒤 running', async () => {
        const repo = mkRepo();
        const factory = mkFactory([broken]);
        const repair = jest.fn(async (): Promise<RunnerCacheRepairOutcome> => ({ repaired: true, entry: 'd48a43ed96baaf3a' }));
        const userPool = new UserMCPPool();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory as never, repairRunnerCache: repair });

        await expect(sv.spawnUserServer('u-1', 's-dc')).resolves.toBeDefined();

        expect(repair).toHaveBeenCalledTimes(1);
        expect(repair).toHaveBeenCalledWith('s-dc', expect.any(Error));
        expect(factory).toHaveBeenCalledTimes(2);
        expect(rows(repo).map(([s]) => s)).toEqual(['starting', 'crashed', 'starting', 'running']);
        expect(rows(repo)[1][1]).toMatch(/^\[broken_runner_cache\] /);
        expect(userPool.has('u-1', 's-dc')).toBe(true);
    });

    it('다시 띄워도 또 깨져 있으면 더 치우지 않고 실패로 남긴다 — 정리 1번, 띄우기 2번, 마지막 원인 broken_runner_cache', async () => {
        const repo = mkRepo();
        const factory = mkFactory([broken, broken, broken]);
        const repair = jest.fn(async (): Promise<RunnerCacheRepairOutcome> => ({ repaired: true, entry: 'd48a43ed96baaf3a' }));
        const sv = new MCPLifecycleSupervisor({ userPool: new UserMCPPool(), repo, clientFactory: factory as never, repairRunnerCache: repair });

        await expect(sv.spawnUserServer('u-1', 's-dc')).rejects.toThrow(/MCP 서버에 연결하지 못했습니다/);

        expect(repair).toHaveBeenCalledTimes(1);
        expect(factory).toHaveBeenCalledTimes(2);
        expect(rows(repo).map(([s]) => s)).toEqual(['starting', 'crashed', 'starting', 'crashed']);
        expect(lastErrorCode(repo)).toBe('broken_runner_cache');
    });

    it('다시 띄운 뒤 다른 원인으로 실패하면 그 원인을 남긴다', async () => {
        const repo = mkRepo();
        const factory = mkFactory([broken, otherExit]);
        const repair = jest.fn(async (): Promise<RunnerCacheRepairOutcome> => ({ repaired: true, entry: 'd48a43ed96baaf3a' }));
        const sv = new MCPLifecycleSupervisor({ userPool: new UserMCPPool(), repo, clientFactory: factory as never, repairRunnerCache: repair });

        await expect(sv.spawnUserServer('u-1', 's-dc')).rejects.toThrow();
        expect(factory).toHaveBeenCalledTimes(2);
        expect(lastErrorCode(repo)).toBe('process_exited');
    });

    it('치우지 못했으면(샌드박스 꺼짐 등) 다시 띄우지 않고 원인 broken_runner_cache 로 실패를 남긴다', async () => {
        const repo = mkRepo();
        const factory = mkFactory([broken]);
        const repair = jest.fn(async (): Promise<RunnerCacheRepairOutcome> => ({ repaired: false, reason: 'sandbox_off' }));
        const sv = new MCPLifecycleSupervisor({ userPool: new UserMCPPool(), repo, clientFactory: factory as never, repairRunnerCache: repair });

        await expect(sv.spawnUserServer('u-1', 's-dc')).rejects.toThrow();
        expect(repair).toHaveBeenCalledTimes(1);
        expect(factory).toHaveBeenCalledTimes(1);
        expect(rows(repo).map(([s]) => s)).toEqual(['starting', 'crashed']);
        expect(lastErrorCode(repo)).toBe('broken_runner_cache');
    });

    it('정리가 throw 해도 원래 실패를 그대로 돌려준다', async () => {
        const repo = mkRepo();
        const sv = new MCPLifecycleSupervisor({
            userPool: new UserMCPPool(), repo, clientFactory: mkFactory([broken]) as never,
            repairRunnerCache: jest.fn().mockRejectedValue(new Error('boom')),
        });
        await expect(sv.spawnUserServer('u-1', 's-dc')).rejects.toThrow(/MCP 서버에 연결하지 못했습니다/);
        expect(lastErrorCode(repo)).toBe('broken_runner_cache');
    });

    it('깨진 캐시가 아닌 실패는 정리하지 않고 다시 띄우지 않는다', async () => {
        const repo = mkRepo();
        const factory = mkFactory([otherExit]);
        const repair = jest.fn();
        const sv = new MCPLifecycleSupervisor({ userPool: new UserMCPPool(), repo, clientFactory: factory as never, repairRunnerCache: repair });

        await expect(sv.spawnUserServer('u-1', 's-dc')).rejects.toThrow();
        expect(repair).not.toHaveBeenCalled();
        expect(factory).toHaveBeenCalledTimes(1);
        expect(lastErrorCode(repo)).toBe('process_exited');
    });

    it('연결 시도마다 한 번 — 다음 시도(새 spawn)는 다시 한 번 치울 수 있다', async () => {
        const repo = mkRepo();
        const factory = mkFactory([broken, broken, broken]);
        const repair = jest.fn(async (): Promise<RunnerCacheRepairOutcome> => ({ repaired: true, entry: 'd48a43ed96baaf3a' }));
        const sv = new MCPLifecycleSupervisor({ userPool: new UserMCPPool(), repo, clientFactory: factory as never, repairRunnerCache: repair });

        await expect(sv.spawnUserServer('u-1', 's-dc')).rejects.toThrow();
        await expect(sv.spawnUserServer('u-1', 's-dc')).resolves.toBeDefined();
        expect(repair).toHaveBeenCalledTimes(2);
        expect(factory).toHaveBeenCalledTimes(4);
    });
});
