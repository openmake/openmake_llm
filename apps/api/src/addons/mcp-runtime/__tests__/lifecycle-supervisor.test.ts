import { getEventListeners } from 'node:events';
import { MCPLifecycleSupervisor } from '../lifecycle-supervisor';
import { releaseClock } from '../release-clock';
import { UserMCPPool } from '../user-pool';

interface MockRepo {
    listUserServers: jest.Mock;
    getServerById: jest.Mock;
    decryptEnvForSpawn: jest.Mock;
    recordInstanceTransition: jest.Mock;
    recordToolsRefreshed: jest.Mock;
    getCatalogToolAllowlist: jest.Mock;
    listAutoSpawnUserIds: jest.Mock;
    closeOrphanInstances: jest.Mock;
}

function mkRepo(): MockRepo {
    return {
        listUserServers: jest.fn().mockResolvedValue([]),
        getServerById: jest.fn(),
        decryptEnvForSpawn: jest.fn().mockResolvedValue({}),
        recordInstanceTransition: jest.fn().mockResolvedValue(undefined),
        recordToolsRefreshed: jest.fn().mockResolvedValue(undefined),
        getCatalogToolAllowlist: jest.fn().mockResolvedValue(null),
        listAutoSpawnUserIds: jest.fn().mockResolvedValue([]),
        closeOrphanInstances: jest.fn().mockResolvedValue(0),
    };
}

/** stdio 자식 프로세스 pid — 'running' 전이에 함께 기록되는지 검증하기 위한 고정값 */
const MOCK_PID = 4242;

function mkClientFactory() {
    const created: Array<{ serverId: string; client: unknown }> = [];
    const factory = jest.fn().mockImplementation((config: { id: string }) => {
        const client = {
            connect: jest.fn().mockResolvedValue(undefined),
            disconnect: jest.fn().mockResolvedValue(undefined),
            listTools: jest.fn().mockResolvedValue({ tools: [] }),
            callTool: jest.fn(),
            on: jest.fn(),
            getPid: jest.fn().mockReturnValue(MOCK_PID),
        };
        created.push({ serverId: config.id, client });
        return client;
    });
    return { factory, created };
}

const mkRow = (overrides: Record<string, unknown>) => ({
    id: overrides.id ?? 's-x',
    user_id: overrides.user_id ?? 'u-1',
    name: 's',
    transport_type: 'stdio',
    command: 'echo',
    args: [],
    env: {},
    url: null,
    visibility: 'user_private',
    catalog_template_id: 'mcp-filesystem',
    auto_spawn: overrides.auto_spawn ?? true,
    enabled: overrides.enabled ?? true,
    created_at: '',
    updated_at: '',
    lifecycle: overrides.lifecycle ?? 'per_session',
    ...overrides,
});

describe('MCPLifecycleSupervisor', () => {
    test('끝나지 않는 시작을 되풀이해 기다리다 그만두어도 걸어 둔 것이 남지 않고, 시작은 하나로 이어진다', async () => {
        const repo = mkRepo();
        repo.listUserServers.mockResolvedValue([mkRow({ id: 's-hang' })]);
        repo.getServerById.mockImplementation(async (id: string) => mkRow({ id }));
        const { factory } = mkClientFactory();
        let finish = (): void => undefined;
        factory.mockImplementation(() => ({
            connect: jest.fn(() => new Promise<void>((r) => { finish = r; })), disconnect: jest.fn().mockResolvedValue(undefined),
            listTools: jest.fn().mockResolvedValue({ tools: [] }), on: jest.fn(), getPid: jest.fn().mockReturnValue(MOCK_PID),
            getTools: () => [], getStatus: () => ({ status: 'connected' }),
        }));
        const userPool = new UserMCPPool();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });
        const spawnOf = () => [...(sv as unknown as { inFlightSpawns: Map<string, { waiters: Set<unknown>; done: Promise<unknown> }> }).inFlightSpawns.values()][0];
        const wait = (signal?: AbortSignal) => sv.ensureUserServers('u-1', 'tool-call', { signal });
        const settle = () => new Promise((r) => setTimeout(r, 5));

        const first = new AbortController();
        const begun = wait(first.signal);
        await settle();
        const spawn = spawnOf();
        const attached = jest.spyOn(spawn.done, 'then');
        expect(spawn.waiters.size).toBe(1);
        first.abort();
        await begun;
        for (let i = 0; i < 20; i++) {
            const stop = new AbortController();
            const waiting = wait(stop.signal);
            await settle();
            expect(spawn.waiters.size).toBe(1);
            stop.abort();
            await waiting;
            expect(getEventListeners(stop.signal, 'abort')).toHaveLength(0);
        }
        expect([spawn.waiters.size, attached.mock.calls.length, factory.mock.calls.length, spawnOf() === spawn]).toEqual([0, 0, 1, true]);

        const live = new AbortController();
        const last = wait(live.signal);
        await settle();
        finish();
        await last;
        expect([userPool.get('u-1', 's-hang') !== undefined, spawn.waiters.size, getEventListeners(live.signal, 'abort').length]).toEqual([true, 0, 0]);
    });


    test('safeSpawn: 같은 서버 동시 spawn 은 1회만 기동하고 같은 client 를 돌려준다 (설치 직후 spawn + ensureUserServers 경합)', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        repo.getServerById.mockImplementation(async (id: string) => mkRow({ id, lifecycle: 'per_session' }));
        const { factory, created } = mkClientFactory();
        // connect 를 늦춰 두 호출이 모두 "풀에 없음" 상태에서 진입하게 한다
        factory.mockImplementation((config: { id: string }) => {
            const client = {
                connect: jest.fn(() => new Promise<void>(r => setTimeout(r, 20))),
                disconnect: jest.fn().mockResolvedValue(undefined),
                listTools: jest.fn().mockResolvedValue({ tools: [] }),
                callTool: jest.fn(),
                on: jest.fn(),
                getPid: jest.fn().mockReturnValue(MOCK_PID),
            };
            created.push({ serverId: config.id, client });
            return client;
        });
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

        const [a, b] = await Promise.all([sv.spawnUserServer('u-1', 's-1', releaseClock.now()), sv.spawnUserServer('u-1', 's-1', releaseClock.now())]);

        expect(factory).toHaveBeenCalledTimes(1);
        expect(a).toBe(b);
        expect(userPool.has('u-1', 's-1')).toBe(true);
        // 완료 후엔 in-flight 가 비워져 stale evict → respawn 경로가 막히지 않는다
        await sv.killUserServer('u-1', 's-1');
        await sv.spawnUserServer('u-1', 's-1', releaseClock.now());
        expect(factory).toHaveBeenCalledTimes(2);
    });

    describe('시작 중인 서버 멈추기', () => {
        /** disconnect() 하면 진행 중인 connect() 가 끊기는 클라이언트 */
        function mkSlowFactory() {
            const clients: Array<{ url: string | null; open(): void; disconnect: jest.Mock }> = [];
            const factory = jest.fn().mockImplementation((config: { url?: string | null }) => {
                let open!: () => void;
                let fail!: (e: Error) => void;
                const connecting = new Promise<void>((resolve, reject) => { open = resolve; fail = reject; });
                connecting.catch(() => undefined);
                const client = {
                    connect: jest.fn(() => connecting),
                    disconnect: jest.fn(async () => { fail(new Error('Connection closed')); }),
                    on: jest.fn(), getPid: jest.fn().mockReturnValue(MOCK_PID), getStatus: () => ({ status: 'connected' }),
                };
                clients.push({ url: config.url ?? null, open, disconnect: client.disconnect });
                return client;
            });
            return { factory, clients };
        }
        const started = async (factory: jest.Mock, n: number) => {
            while (factory.mock.calls.length < n) await new Promise((r) => setTimeout(r, 1));
        };
        const statesOf = (repo: MockRepo) => repo.recordInstanceTransition.mock.calls.map((c) => c[2]);

        test('연결 중에 멈추면 풀에 들어오지 않고, 실패가 아니라 멈춤으로 남는다', async () => {
            const userPool = new UserMCPPool();
            const repo = mkRepo();
            repo.getServerById.mockImplementation(async (id: string) => mkRow({ id }));
            const { factory, clients } = mkSlowFactory();
            const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

            const spawn = sv.spawnUserServer('u-1', 's-1', releaseClock.now()).catch((e: Error) => e);
            await started(factory, 1);
            expect(await sv.killUserServer('u-1', 's-1')).toBe(true);

            expect(await spawn).toBeInstanceOf(Error);
            expect(clients[0].disconnect).toHaveBeenCalled();
            expect(userPool.has('u-1', 's-1')).toBe(false);
            expect(statesOf(repo)).toEqual(['starting', 'stopped']);
            expect(await sv.killUserServer('u-1', 's-1')).toBe(false);
        });

        test('멈추는 사이 연결이 끝나 버려도 풀에 넣지 않고 닫는다', async () => {
            const userPool = new UserMCPPool();
            const repo = mkRepo();
            repo.getServerById.mockImplementation(async (id: string) => mkRow({ id }));
            let open!: () => void;
            const disconnect = jest.fn(async () => open());
            const factory = jest.fn().mockReturnValue({
                connect: jest.fn(() => new Promise<void>((resolve) => { open = resolve; })), disconnect,
                on: jest.fn(), getPid: jest.fn().mockReturnValue(MOCK_PID), getStatus: () => ({ status: 'connected' }),
            });
            const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

            const spawn = sv.spawnUserServer('u-1', 's-1', releaseClock.now()).catch((e: Error) => e);
            await started(factory, 1);
            await sv.killUserServer('u-1', 's-1');

            expect(await spawn).toBeInstanceOf(Error);
            expect(disconnect).toHaveBeenCalledTimes(2);
            expect(userPool.has('u-1', 's-1')).toBe(false);
            expect(statesOf(repo)).toEqual(['starting', 'stopped']);
        });

        test('띄우기 전에 멈추면 클라이언트를 만들지 않는다', async () => {
            const userPool = new UserMCPPool();
            const repo = mkRepo();
            let loaded!: () => void;
            repo.getServerById.mockImplementation((id: string) => new Promise((resolve) => { loaded = () => resolve(mkRow({ id })); }));
            const { factory } = mkSlowFactory();
            const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

            const spawn = sv.spawnUserServer('u-1', 's-1', releaseClock.now()).catch((e: Error) => e);
            while (!loaded) await new Promise((r) => setTimeout(r, 1));
            const kill = sv.killUserServer('u-1', 's-1');
            loaded();
            await kill;

            expect(await spawn).toBeInstanceOf(Error);
            expect(factory).not.toHaveBeenCalled();
            expect(statesOf(repo)).toEqual(['stopped']);
        });

        test('서버를 끄면 연결 중인 것까지 닫고, 그 뒤의 시작은 띄우지 않는다', async () => {
            const userPool = new UserMCPPool();
            const repo = mkRepo();
            repo.getServerById.mockImplementation(async (id: string) => mkRow({ id }));
            const { factory, clients } = mkSlowFactory();
            const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

            const spawn = sv.spawnUserServer('u-1', 's-1', releaseClock.now()).catch((e: Error) => e);
            await started(factory, 1);
            await sv.shutdownAll();

            expect(clients[0].disconnect).toHaveBeenCalled();
            expect(await spawn).toBeInstanceOf(Error);
            await expect(sv.spawnUserServer('u-1', 's-2', releaseClock.now())).rejects.toThrow('멈췄습니다');
            expect(factory).toHaveBeenCalledTimes(1);
            expect(userPool.size()).toBe(0);
        });

        test('멈춘 뒤 다시 띄우면 바뀐 설정으로 새로 붙고, 옛 시작은 남지 않는다', async () => {
            const userPool = new UserMCPPool();
            const repo = mkRepo();
            let url = 'https://old.example/mcp';
            repo.getServerById.mockImplementation(async (id: string) => mkRow({ id, transport_type: 'streamable-http', command: null, url }));
            const { factory, clients } = mkSlowFactory();
            const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

            const first = sv.spawnUserServer('u-1', 's-1', releaseClock.now()).catch((e: Error) => e);
            await started(factory, 1);
            url = 'https://new.example/mcp';
            const kill = sv.killUserServer('u-1', 's-1');
            const second = sv.spawnUserServer('u-1', 's-1', releaseClock.now());
            await kill;
            await started(factory, 2);
            clients[1].open();

            expect(await first).toBeInstanceOf(Error);
            const client = await second;
            expect(clients.map((c) => c.url)).toEqual(['https://old.example/mcp', 'https://new.example/mcp']);
            expect(userPool.get('u-1', 's-1')).toBe(client);
            expect(clients[1].disconnect).not.toHaveBeenCalled();
        });

        test('로그아웃하면 그 사용자의 시작만 멈춘다', async () => {
            const userPool = new UserMCPPool();
            const repo = mkRepo();
            repo.getServerById.mockImplementation(async (id: string) => mkRow({ id, user_id: id === 's-2' ? 'u-2' : 'u-1' }));
            const { factory, clients } = mkSlowFactory();
            const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

            const mine = sv.spawnUserServer('u-1', 's-1', releaseClock.now()).catch((e: Error) => e);
            await started(factory, 1);
            const other = sv.spawnUserServer('u-2', 's-2', releaseClock.now());
            await started(factory, 2);
            await sv.onUserLogout('u-1');
            clients[1].open();

            expect(await mine).toBeInstanceOf(Error);
            await other;
            expect([userPool.has('u-1', 's-1'), userPool.has('u-2', 's-2')]).toEqual([false, true]);
            expect(repo.recordInstanceTransition).toHaveBeenCalledWith('s-1', 'u-1', 'stopped');
        });

        test('연결에 실패한 클라이언트는 닫는다 — 띄운 프로세스가 남지 않는다', async () => {
            const repo = mkRepo();
            repo.getServerById.mockImplementation(async (id: string) => mkRow({ id }));
            const disconnect = jest.fn().mockResolvedValue(undefined);
            const factory = jest.fn().mockReturnValue({ connect: jest.fn().mockRejectedValue(new Error('listTools 실패')), disconnect, on: jest.fn() });
            const sv = new MCPLifecycleSupervisor({ userPool: new UserMCPPool(), repo, clientFactory: factory });

            await expect(sv.spawnUserServer('u-1', 's-1', releaseClock.now())).rejects.toThrow('listTools 실패');
            expect(disconnect).toHaveBeenCalledTimes(1);
            expect(statesOf(repo)).toEqual(['starting', 'crashed']);
        });

        test('우리가 띄운 프로세스의 인증 실패는 로그인으로 풀리지 않는다 — 로그인 필요로 적지 않는다', async () => {
            const recorded = async (transport_type: string) => {
                const repo = mkRepo();
                repo.getServerById.mockImplementation(async (id: string) => mkRow({ id, transport_type, url: 'https://mcp.example.com/mcp' }));
                const factory = jest.fn().mockReturnValue({ connect: jest.fn().mockRejectedValue(new Error('401 Unauthorized')), disconnect: jest.fn().mockResolvedValue(undefined), on: jest.fn() });
                await new MCPLifecycleSupervisor({ userPool: new UserMCPPool(), repo, clientFactory: factory }).spawnUserServer('u-1', 's-1', releaseClock.now()).catch(() => undefined);
                return repo.recordInstanceTransition.mock.calls.find((c: unknown[]) => c[2] === 'crashed')?.[4];
            };
            expect(await recorded('stdio')).toBe('[unknown] 401 Unauthorized');
            expect(await recorded('streamable-http')).toBe('[auth_required] 401 Unauthorized');
        });

        test('상대가 준 상태 코드·본문은 밖으로 던지지 않는다', async () => {
            const repo = mkRepo();
            repo.getServerById.mockImplementation(async (id: string) => mkRow({ id, transport_type: 'streamable-http', url: 'https://mcp.example.com/mcp' }));
            const refused = Object.assign(new Error('Error POSTing to endpoint: <html><body>secret page</body></html>'), { status: 401, data: { status: 401 } });
            const factory = jest.fn().mockReturnValue({ connect: jest.fn().mockRejectedValue(refused), disconnect: jest.fn().mockResolvedValue(undefined), on: jest.fn() });
            const sv = new MCPLifecycleSupervisor({ userPool: new UserMCPPool(), repo, clientFactory: factory });

            const failure = await sv.spawnUserServer('u-1', 's-1', releaseClock.now()).catch((e: unknown) => e);
            expect(failure).toMatchObject({ statusCode: 424, code: 'MCP_CONNECT_FAILED', cause: refused });
            expect((failure as Error).message).not.toMatch(/<|secret page/);
            expect(repo.recordInstanceTransition).toHaveBeenCalledWith('s-1', 'u-1', 'crashed', undefined, expect.stringMatching(/^\[auth_required\] /));
        });
    });

    test('onUserLogin: auto_spawn=true + lifecycle=per_session 만 spawn', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        repo.listUserServers.mockResolvedValue([
            mkRow({ id: 's-session', lifecycle: 'per_session', auto_spawn: true }),
            mkRow({ id: 's-chat', lifecycle: 'per_chat', auto_spawn: true }),
            mkRow({ id: 's-off', lifecycle: 'per_session', auto_spawn: false }),
        ]);
        repo.getServerById.mockImplementation(async (id: string) =>
            mkRow({ id, lifecycle: id === 's-session' ? 'per_session' : 'per_chat' }));
        const { factory } = mkClientFactory();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

        await sv.onUserLogin('u-1');

        expect(factory).toHaveBeenCalledTimes(1);
        expect(factory.mock.calls[0][0].id).toBe('s-session');
        expect(userPool.has('u-1', 's-session')).toBe(true);
        expect(userPool.has('u-1', 's-chat')).toBe(false);
        expect(userPool.has('u-1', 's-off')).toBe(false);
        expect(repo.recordInstanceTransition).toHaveBeenCalledWith('s-session', 'u-1', 'starting');
        // pid 를 함께 기록해야 헬스체크가 생존을 검증할 수 있다 (미전달 시 전량 NULL → missingPid 만 반환)
        expect(repo.recordInstanceTransition).toHaveBeenCalledWith('s-session', 'u-1', 'running', MOCK_PID);
    });

    test('onChatStart: per_chat + per_session(auto_spawn) ensure, auto_spawn=false 제외', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        repo.listUserServers.mockResolvedValue([
            mkRow({ id: 's-chat', lifecycle: 'per_chat' }),
            mkRow({ id: 's-session', lifecycle: 'per_session' }),
            mkRow({ id: 's-off', lifecycle: 'per_session', auto_spawn: false }),
        ]);
        repo.getServerById.mockImplementation(async (id: string) =>
            mkRow({ id, lifecycle: id === 's-chat' ? 'per_chat' : 'per_session' }));
        const { factory } = mkClientFactory();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

        await sv.onChatStart('u-1', 'chat-x');

        // 세션 도중 설치/재시작 복구를 위해 per_session 도 채팅 시점에 ensure.
        expect(userPool.has('u-1', 's-chat')).toBe(true);
        expect(userPool.has('u-1', 's-session')).toBe(true);
        expect(userPool.has('u-1', 's-off')).toBe(false);
    });

    test('ensureUserServers: 넘겨받은 번호 뒤에 해제한 서버는 띄우지 않고 나머지는 띄운다', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        repo.listUserServers.mockResolvedValue([mkRow({ id: 's-gone' }), mkRow({ id: 's-kept' })]);
        repo.getServerById.mockImplementation(async (id: string) => mkRow({ id }));
        const { factory } = mkClientFactory();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });
        const since = releaseClock.now();
        await sv.killUserServer('u-1', 's-gone');

        await sv.ensureUserServers('u-1', 'tool-retry', { since });

        expect([userPool.has('u-1', 's-gone'), userPool.has('u-1', 's-kept')]).toEqual([false, true]);
    });

    test('onChatEnd: per_chat 서버만 kill', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        repo.listUserServers.mockResolvedValue([
            mkRow({ id: 's-chat', lifecycle: 'per_chat' }),
            mkRow({ id: 's-session', lifecycle: 'per_session' }),
        ]);
        repo.getServerById.mockImplementation(async (id: string) =>
            mkRow({ id, lifecycle: id === 's-chat' ? 'per_chat' : 'per_session' }));
        const { factory } = mkClientFactory();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

        await sv.onChatStart('u-1', 'chat-x');
        await sv.onUserLogin('u-1');
        expect(userPool.size()).toBe(2);

        await sv.onChatEnd('u-1', 'chat-x');

        expect(userPool.has('u-1', 's-chat')).toBe(false);
        expect(userPool.has('u-1', 's-session')).toBe(true);
        expect(repo.recordInstanceTransition).toHaveBeenCalledWith('s-chat', 'u-1', 'stopped');
    });

    test('onUserLogout: 사용자 모든 서버 kill', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        repo.listUserServers.mockResolvedValue([
            mkRow({ id: 's-1', lifecycle: 'per_session' }),
        ]);
        repo.getServerById.mockImplementation(async (id: string) =>
            mkRow({ id }));
        const { factory } = mkClientFactory();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

        await sv.onUserLogin('u-1');
        expect(userPool.has('u-1', 's-1')).toBe(true);

        await sv.onUserLogout('u-1');
        expect(userPool.size()).toBe(0);
    });

    test('spawnUserServer: 명시적 호출 (start endpoint)', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        repo.getServerById.mockResolvedValue(mkRow({ id: 's-x', user_id: 'u-1' }));
        const { factory } = mkClientFactory();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

        const client = await sv.spawnUserServer('u-1', 's-x', releaseClock.now());
        expect(client).toBeDefined();
        expect(userPool.has('u-1', 's-x')).toBe(true);
    });

    test('crash 시 풀에서 제거 + crashed 상태 기록', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        repo.getServerById.mockResolvedValue(mkRow({ id: 's-crash', user_id: 'u-1' }));
        const handlers: Record<string, (...args: unknown[]) => void> = {};
        const factory = jest.fn().mockImplementation(() => ({
            connect: jest.fn().mockResolvedValue(undefined),
            disconnect: jest.fn().mockResolvedValue(undefined),
            listTools: jest.fn().mockResolvedValue({ tools: [] }),
            callTool: jest.fn(),
            on: jest.fn().mockImplementation((event: string, fn: (...args: unknown[]) => void) => {
                handlers[event] = fn;
            }),
        }));
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory as never });

        await sv.spawnUserServer('u-1', 's-crash', releaseClock.now());
        expect(userPool.has('u-1', 's-crash')).toBe(true);

        handlers['exit']?.(137, null, 'SIGKILL');
        await new Promise(r => setTimeout(r, 50));

        expect(userPool.has('u-1', 's-crash')).toBe(false);
        expect(repo.recordInstanceTransition).toHaveBeenCalledWith(
            's-crash', 'u-1', 'crashed', undefined, expect.stringContaining('exit'),
        );
    });
    test.each([
        ['true', { sandbox_bridge_allowed: true }, true],
        ['false', { sandbox_bridge_allowed: false }, false],
        ['미지정', {}, false],
    ])('spawn config 에 관리자 bridge 허용 옵션 전달 — 행 %s', async (_n, over, expected) => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        repo.getServerById.mockResolvedValue(mkRow({ id: 's-b', user_id: 'u-1', ...over }));
        const { factory } = mkClientFactory();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory });

        await sv.spawnUserServer('u-1', 's-b', releaseClock.now());
        expect(factory).toHaveBeenCalledTimes(1);
        expect(factory.mock.calls[0][0].sandbox_bridge_allowed).toBe(expected);
    });
});
