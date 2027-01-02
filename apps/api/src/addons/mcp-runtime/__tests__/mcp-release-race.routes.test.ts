/**
 * 해제보다 먼저 시작한 요청 — 첫 조회나 승인 조회에 걸려 있는 동안 해제·삭제가 끝나면, 조회가 풀려도 띄우거나 등록하지 않는다.
 * 경로·레지스트리·사용자 풀은 실제 코드를 쓰고 DB 조회만 붙든다.
 */
jest.mock('../../../auth', () => ({
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { id: 'u-1', role: 'admin' }; next(); },
    optionalAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
interface FakeClient { connect: () => Promise<void>; finish: () => void; disconnect: jest.Mock }
const clients: FakeClient[] = [];
const mockNewClient = (): FakeClient => {
    let finish!: () => void;
    const connected = new Promise<void>((resolve) => { finish = resolve; });
    const client = { connect: () => connected, finish, disconnect: jest.fn(async () => undefined), on: jest.fn(), getTools: () => [], getPid: () => 1, getStatus: () => ({ status: 'connected' }) };
    clients.push(client);
    return client;
};
jest.mock('../external-client', () => ({ ExternalMCPClient: jest.fn(() => mockNewClient()) }));
const server = { id: 's', user_id: 'u-1' as string | null, name: 'notes', transport_type: 'stdio', url: 'https://mcp.example.com/', command: 'npx', args: [], visibility: 'user_private', enabled: true, auto_spawn: true, env: null, status: 'active' };
/** 다음 한 번의 조회를 붙든다 */
type Held = 'running' | 'stopped' | 'apply' | 'token' | 'setServerAutoSpawn' | 'getOwnedServers' | 'listUserServers' | 'getServerById' | 'getServerStatus' | 'deleteMcpServer';
const holds = new Map<Held, { reached: () => void; until: Promise<void> }>();
function hold(name: Held): { reached: Promise<void>; release: () => void } {
    let release!: () => void;
    let reached!: () => void;
    const until = new Promise<void>((resolve) => { release = resolve; });
    const arrived = new Promise<void>((resolve) => { reached = resolve; });
    holds.set(name, { reached, until });
    return { reached: arrived, release };
}
/** 값은 붙들리기 전에 읽는다 — 먼저 읽은 옛 값을 들고 있는 요청이다 */
const mockRead = async <T>(name: Held, value: () => T): Promise<T> => {
    const v = value();
    const held = holds.get(name);
    if (held) { holds.delete(name); held.reached(); await held.until; }
    return v;
};
const mockAudit = jest.fn(async () => undefined);
const mockRepo = {
    getServerById: () => mockRead('getServerById', () => ({ ...server })), getServerStatus: () => mockRead('getServerStatus', () => server.status),
    setServerAutoSpawn: () => mockRead('setServerAutoSpawn', () => true), getOwnedServers: () => mockRead('getOwnedServers', () => [{ ...server }]), getLatestConnectErrors: async () => new Map(),
    listUserServers: () => mockRead('listUserServers', () => [{ ...server }]), decryptEnvForSpawn: async () => ({}), recordInstanceTransition: (_s: string, _u: string, status: string) => (status === 'stopped' || status === 'running' ? mockRead(status, () => undefined) : Promise.resolve()), getCatalogToolAllowlist: async () => null,
};
jest.mock('../data/mcp-catalog-repository', () => ({ McpCatalogRepository: jest.fn(() => mockRepo) }));
jest.mock('../data/mcp-server-repository', () => ({
    McpServerRepository: jest.fn(() => ({ getMcpServerById: async () => ({ ...server }), deleteMcpServer: () => mockRead('deleteMcpServer', () => true) })),
}));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}), getUnifiedDatabase: () => ({ getPool: () => ({ query: async () => ({ rows: [] }) }) }) }));
jest.mock('@modelcontextprotocol/client', () => ({ ...jest.requireActual('@modelcontextprotocol/client'), auth: () => mockRead('token', () => 'AUTHORIZED') }));
jest.mock('../../../install/apply', () => ({ applyInstallPlan: () => mockRead('apply', () => ({ activeServerIds: ['s'], changedServerIds: ['s'], removedServerIds: [], result: { mode: 'update', skills: [], agents: [], mcpServers: [], removed: [] } })) }));
jest.mock('../../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: mockAudit }) }));
jest.mock('../oauth-provider', () => ({
    consumeMcpOAuthState: async () => ({ serverId: 's', userId: 'u-1' }),
    McpOAuthProvider: jest.fn(() => ({ requestedScope: async () => undefined, invalidateCredentials: async () => undefined })),
}));
jest.mock('../sandbox-bootstrap', () => ({ ...jest.requireActual('../sandbox-bootstrap'), removeSandboxCacheVolume: jest.fn(async () => false) }));
const mockLive = { registry: null as unknown, supervisor: null as unknown };
jest.mock('../index', () => ({ getUnifiedMCPClient: () => ({ getServerRegistry: () => mockLive.registry }) }));
jest.mock('../lifecycle-supervisor', () => ({ ...jest.requireActual('../lifecycle-supervisor'), getLifecycleSupervisor: () => mockLive.supervisor }));

import express from 'express';
import request from 'supertest';
import { errorHandler } from '../../../utils/error-handler';
import { InstallService } from '../../../install/service';
import { registerToolRuntime, resetToolRuntime } from '../../../runtime-ports/tool-runtime';
import { MCPLifecycleSupervisor } from '../lifecycle-supervisor';
import { releaseClock } from '../release-clock';
import { mcpOAuthRouter } from '../routes/mcp-oauth.routes';
import { mcpToolRuntime } from '../runtime';
import { mcpCatalogRouter } from '../routes/mcp-catalog.routes';
import { mcpRouter } from '../routes/mcp.routes';
import { MCPServerRegistry } from '../server-registry';
import { UserMCPPool } from '../user-pool';

const app = express();
app.use(express.json());
app.use('/api/mcp', mcpCatalogRouter, mcpOAuthRouter, mcpRouter);
app.use(errorHandler);
const tools = { registerExternalTools: jest.fn(), unregisterExternalTools: jest.fn() };
let pool: UserMCPPool;
let registry: MCPServerRegistry;
const send = (action: string) => request(app).post(`/api/mcp/servers/s/${action}`).then((r) => r.status);
const until = async (done: () => boolean): Promise<void> => { while (!done()) await new Promise((r) => { setTimeout(r, 1); }); };
const rest = () => new Promise((r) => { setTimeout(r, 20); });
const attached = () => [clients.length, pool.has('u-1', 's'), registry.getServerStatus('s'), tools.registerExternalTools.mock.calls.length];

beforeEach(() => {
    clients.length = 0; holds.clear(); jest.clearAllMocks();
    Object.assign(server, { user_id: 'u-1', visibility: 'user_private', enabled: true, status: 'active', lifecycle: 'per_session' });
    pool = new UserMCPPool();
    registry = new MCPServerRegistry(tools as never);
    Object.assign(mockLive, { registry, supervisor: new MCPLifecycleSupervisor({ userPool: pool, repo: mockRepo as never, clientFactory: mockNewClient as never }) });
});

describe.each([['사용자 서버', { user_id: 'u-1', visibility: 'user_private' }], ['전역 서버', { user_id: null, visibility: 'global' }]])('%s', (_kind, row) => {
    beforeEach(() => { Object.assign(server, row); });

    it.each([['connect', 'disconnect'], ['start', 'stop'], ['connect', 'stop'], ['start', 'disconnect']])('/%s 의 첫 조회 중에 /%s 이 끝나면 띄우지 않는다', async (begin, end) => {
        const held = hold('getServerById');
        const starting = send(begin);
        await held.reached;
        expect(await send(end)).toBeLessThan(300);
        held.release();
        expect(await starting).toBeGreaterThanOrEqual(400);
        await rest();
        expect(attached()).toEqual([0, false, undefined, 0]);
    });

    it('해제하지 않았으면 조회가 늦어도 연결된다', async () => {
        const held = hold('getServerById');
        const starting = send('connect');
        await held.reached;
        held.release();
        await until(() => clients.length === 1);
        clients[0].finish();
        expect(await starting).toBe(200);
    });

    it('지우는 도중에 출발한 시작은 지운 뒤 닫힌다', async () => {
        const held = hold('deleteMcpServer');
        const removing = request(app).delete('/api/mcp/servers/s').then((r) => r.status);
        await held.reached;
        const starting = send('connect');
        await until(() => clients.length === 1);
        held.release();
        await until(() => clients[0].disconnect.mock.calls.length > 0);
        clients[0].finish();
        expect(await removing).toBe(200);
        expect(await starting).toBeGreaterThanOrEqual(400);
        expect(attached()).toEqual([1, false, undefined, 0]);
    });

    it('지우는 도중에 이미 붙은 연결도 지운 뒤 닫힌다', async () => {
        const held = hold('deleteMcpServer');
        const removing = request(app).delete('/api/mcp/servers/s').then((r) => r.status);
        await held.reached;
        const starting = send('connect');
        await until(() => clients.length === 1);
        clients[0].finish();
        expect(await starting).toBe(200);
        held.release();
        expect(await removing).toBe(200);
        expect([clients[0].disconnect.mock.calls.length > 0, pool.has('u-1', 's'), registry.getServerStatus('s')]).toEqual([true, false, undefined]);
    });
});

it.each(['connect', 'start'])('사용자 서버의 승인 조회 중에 해제하면 /%s 는 띄우지 않는다', async (begin) => {
    const held = hold('getServerStatus');
    const starting = send(begin);
    await held.reached;
    const ending = send('disconnect');
    await rest();
    held.release();
    expect(await ending).toBe(200);
    expect(await starting).toBeGreaterThanOrEqual(400);
    expect(attached()).toEqual([0, false, undefined, 0]);
});

it.each([['꺼 둔', { enabled: false }], ['주인이 바뀐', { user_id: 'u-2' }], ['승인이 회수된', { status: 'archived' }]])('자동 시작도 목록을 읽은 뒤 %s 서버는 띄우지 않는다', async (_name, change) => {
    const held = hold('listUserServers');
    const ensuring = (mockLive.supervisor as MCPLifecycleSupervisor).ensureUserServers('u-1');
    await held.reached;
    Object.assign(server, change);
    held.release();
    await ensuring;
    expect(attached()).toEqual([0, false, undefined, 0]);
});

it('자동 시작이 목록을 읽는 동안 해제되면 띄우지 않는다', async () => {
    const held = hold('listUserServers');
    const ensuring = (mockLive.supervisor as MCPLifecycleSupervisor).ensureUserServers('u-1');
    await held.reached;
    expect(await send('disconnect')).toBe(200);
    held.release();
    await ensuring;
    expect(attached()).toEqual([0, false, undefined, 0]);
});

describe('해제한 뒤 새로 연결하면 앞선 요청만 멈춘다', () => {
    it('사용자 서버 — 앞선 요청이 띄우기 전 조회에 들어갈 즈음 새 요청이 와도 새 요청은 연결된다', async () => {
        const held = hold('getServerById');
        const old = send('connect');
        await held.reached;
        expect(await send('disconnect')).toBe(200);
        const next = hold('getServerById'); // 앞선 요청이 띄우기로 들어가면 여기 걸린다
        held.release();
        await rest();
        const fresh = send('connect');
        await rest();
        next.release();
        await until(() => clients.length === 1);
        clients[0].finish();
        expect(await old).toBeGreaterThanOrEqual(400);
        expect(await fresh).toBe(200);
        expect([clients.length, pool.has('u-1', 's'), clients[0].disconnect.mock.calls.length]).toEqual([1, true, 0]);
    });

    it.each([['사용자 서버', { user_id: 'u-1', visibility: 'user_private' }], ['전역 서버', { user_id: null, visibility: 'global' }]])('%s — 앞선 요청은 이미 붙은 새 연결도 나눠 쓰지 않는다', async (_kind, row) => {
        Object.assign(server, row);
        const held = hold('getServerById');
        const old = send('connect');
        await held.reached;
        expect(await send('disconnect')).toBe(200);
        const fresh = send('connect');
        await until(() => clients.length === 1);
        clients[0].finish();
        expect(await fresh).toBe(200);
        held.release();
        expect(await old).toBeGreaterThanOrEqual(400);
        expect([clients.length, clients[0].disconnect.mock.calls.length]).toEqual([1, 0]);
    });

    it.each([['사용자 서버', { user_id: 'u-1', visibility: 'user_private' }], ['전역 서버', { user_id: null, visibility: 'global' }]])('%s — 앞선 요청은 시작 중인 새 연결을 나눠 쓰지 않는다', async (_kind, row) => {
        Object.assign(server, row);
        const held = hold('getServerById');
        const old = send('connect');
        await held.reached;
        expect(await send('disconnect')).toBe(200);
        const fresh = send('connect');
        await until(() => clients.length === 1);
        held.release();
        expect(await old).toBeGreaterThanOrEqual(400);
        clients[0].finish();
        expect(await fresh).toBe(200);
        expect([clients.length, clients[0].disconnect.mock.calls.length]).toEqual([1, 0]);
    });

    it('해제 전에 출발해 아직 진행 목록에 있는 시작은 나눠 쓰지 않는다', async () => {
        const sv = mockLive.supervisor as MCPLifecycleSupervisor;
        const held = hold('getServerById');
        const old = sv.spawnUserServer('u-1', 's', releaseClock.now()).then(() => '연결', () => '멈춤');
        await held.reached;
        releaseClock.release('s'); // 다른 길의 해제 — 진행 목록은 그대로다
        expect(sv.getStarting('u-1', 's')).toBeUndefined();
        const fresh = sv.spawnUserServer('u-1', 's', releaseClock.now());
        held.release();
        expect(await old).toBe('멈춤');
        await until(() => clients.length === 1);
        clients[0].finish();
        await fresh;
        expect(attached().slice(0, 2)).toEqual([1, true]);
    });
});

it('다른 사용자의 다른 서버를 해제해도 이 서버의 시작은 그대로다', async () => {
    const held = hold('getServerById');
    const starting = send('connect');
    await held.reached;
    await (mockLive.supervisor as MCPLifecycleSupervisor).killUserServer('u-2', 'other');
    held.release();
    await until(() => clients.length === 1);
    clients[0].finish();
    expect(await starting).toBe(200);
});

describe('자동 연결 켜기', () => {
    const turnOn = () => request(app).patch('/api/mcp/servers/s/auto-spawn').send({ auto_spawn: true });

    it.each(['getServerById', 'setServerAutoSpawn'] as const)('%s 중에 해제하면 설정만 바꾸고 띄우지 않는다', async (at) => {
        const held = hold(at);
        const turning = turnOn().then((r) => r);
        await held.reached;
        expect(await send('disconnect')).toBe(200);
        held.release();
        expect((await turning).body.data.spawned).toBe(false);
        expect(attached()).toEqual([0, false, undefined, 0]);
    });

    it('해제하지 않았으면 바로 띄운다', async () => {
        const turning = turnOn().then((r) => r);
        await until(() => clients.length === 1);
        clients[0].finish();
        expect((await turning).body.data.spawned).toBe(true);
    });
});

describe('로그인 콜백', () => {
    const callback = () => request(app).get('/api/mcp/oauth/callback?code=c&state=x').then((r) => r.status);

    it('토큰을 바꾸는 동안 해제하면 로그인만 끝내고 띄우지 않는다', async () => {
        const held = hold('token');
        const signing = callback();
        await held.reached;
        expect(await send('disconnect')).toBe(200);
        held.release();
        expect(await signing).toBe(302);
        expect(attached()).toEqual([0, false, undefined, 0]);
    });

    it('해제하지 않았으면 떠 있던 연결을 닫고 새로 띄운다', async () => {
        const first = send('connect');
        await until(() => clients.length === 1);
        clients[0].finish();
        await first;
        const signing = callback();
        await until(() => clients.length === 2);
        clients[1].finish();
        expect(await signing).toBe(302);
        expect([clients[0].disconnect.mock.calls.length, pool.get('u-1', 's')]).toEqual([1, clients[1]]);
    });

    it('해제한 뒤 새로 연결해 두었으면 그 연결을 새 토큰으로 바꾼다', async () => {
        const held = hold('token');
        const signing = callback();
        await held.reached;
        await send('disconnect');
        const fresh = send('connect');
        await until(() => clients.length === 1);
        clients[0].finish();
        await fresh;
        held.release();
        await until(() => clients.length === 2);
        clients[1].finish();
        await signing;
        expect([clients[0].disconnect.mock.calls.length, pool.get('u-1', 's')]).toEqual([1, clients[1]]);
    });

    it('옛 연결을 닫는 동안 해제해도 다시 띄우지 않는다', async () => {
        const first = send('connect');
        await until(() => clients.length === 1);
        clients[0].finish();
        await first;
        let closed!: () => void;
        clients[0].disconnect.mockImplementation(() => new Promise<undefined>((resolve) => { closed = () => resolve(undefined); }));
        const signing = callback();
        await until(() => clients[0].disconnect.mock.calls.length > 0);
        const ending = send('disconnect');
        await rest();
        closed();
        expect([await signing, await ending]).toEqual([302, 200]);
        expect([clients.length, pool.has('u-1', 's')]).toEqual([1, false]);
    });
});

describe('설치 계획', () => {
    beforeEach(() => { registerToolRuntime(mcpToolRuntime); });
    afterEach(() => { resetToolRuntime(); });
    const plan = { userId: 'u-1', result: { mcpServers: [{ id: 's' }] } } as never;

    it('다시 연결 — 상태를 읽는 동안 해제하면 띄우지 않는다', async () => {
        const held = hold('getOwnedServers');
        const again = new InstallService({} as never).reconnect(plan, releaseClock.now());
        await held.reached;
        expect(await send('disconnect')).toBe(200);
        held.release();
        await again;
        await rest();
        expect(attached()).toEqual([0, false, undefined, 0]);
    });

    it('다시 연결 — 해제하지 않았으면 띄운다', async () => {
        await new InstallService({} as never).reconnect(plan, releaseClock.now());
        await until(() => clients.length === 1);
    });

    it.each([['그대로면 옛 연결을 닫고 새 설정으로 띄운다', false, 2], ['적용하는 동안 해제했으면 띄우지 않는다', true, 1]])('적용 — %s', async (_name, released, count) => {
        const first = send('connect');
        await until(() => clients.length === 1);
        clients[0].finish();
        await first;
        const held = hold('apply');
        const applying = new InstallService({} as never).applyPlan({ userId: 'u-1', planId: 'p' } as never);
        await held.reached;
        if (released) await send('disconnect');
        held.release();
        await applying;
        await rest();
        expect([clients.length, clients[0].disconnect.mock.calls.length]).toEqual([count, 1]);
    });
});

describe('늦게 끝난 정리는 그사이 새로 붙은 연결을 닫지 않는다', () => {
    const supervisor = () => mockLive.supervisor as MCPLifecycleSupervisor;
    /** 연결 하나를 끝까지 붙인다 */
    async function attach(): Promise<FakeClient> {
        const n = clients.length;
        const starting = send('connect');
        await until(() => clients.length === n + 1);
        clients[n].finish();
        expect(await starting).toBe(200);
        return clients[n];
    }
    const signIn = () => request(app).get('/api/mcp/oauth/callback?code=c&state=x').then((r) => r.status);
    const kept = (client: FakeClient) => [pool.get('u-1', 's') === (client as never), client.disconnect.mock.calls.length];

    it.each([['로그인 콜백의 교체', signIn], ['해제', () => supervisor().killUserServer('u-1', 's')], ['로그아웃', () => supervisor().onUserLogout('u-1')]])('%s 가 기록을 기다리는 사이 해제하고 다시 연결해도', async (_name, clean) => {
        const first = await attach();
        const held = hold('stopped');
        const cleaning = clean();
        await held.reached;
        expect(await send('disconnect')).toBe(200);
        const fresh = await attach();
        held.release();
        await cleaning;
        expect([...kept(fresh), clients.length, first.disconnect.mock.calls.length]).toEqual([true, 0, 2, 1]);
    });

    it('시작을 멈추는 교체가 기록을 기다리는 사이에도', async () => {
        const starting = send('connect');
        await until(() => clients.length === 1);
        const held = hold('stopped');
        const signing = signIn();
        await until(() => clients[0].disconnect.mock.calls.length > 0);
        clients[0].finish();
        await held.reached;
        expect(await starting).toBeGreaterThanOrEqual(400);
        expect(await send('disconnect')).toBe(200);
        const fresh = await attach();
        held.release();
        await signing;
        expect(kept(fresh)).toEqual([true, 0]);
    });

    it('채팅이 끝나 목록을 읽는 사이 다시 연결해도', async () => {
        Object.assign(server, { lifecycle: 'per_chat' });
        await attach();
        const held = hold('listUserServers');
        const ending = supervisor().onChatEnd('u-1', 'c');
        await held.reached;
        await send('disconnect');
        const fresh = await attach();
        held.release();
        await ending;
        expect(kept(fresh)).toEqual([true, 0]);
    });

    it('앞선 연결의 종료 이벤트가 늦게 와도', async () => {
        const first = await attach();
        await send('disconnect');
        const fresh = await attach();
        const exit = (first as unknown as { on: jest.Mock }).on.mock.calls.find(([event]) => event === 'exit')?.[1] as (code: number) => void;
        exit(1);
        await rest();
        expect(kept(fresh)).toEqual([true, 0]);
    });

    it('지금 연결이 스스로 끝나면 풀에서 뺀다', async () => {
        const first = await attach();
        ((first as unknown as { on: jest.Mock }).on.mock.calls.find(([event]) => event === 'exit')?.[1] as (code: number) => void)(1);
        expect(pool.has('u-1', 's')).toBe(false);
    });
});

describe('해제는 번호를 첫 기다림 전에 모두 올린다 — 그 뒤에 시작한 연결은 멈추지 않는다', () => {
    /** 앞선 정리가 기록을 기다리는 사이 시작해, 정리가 끝난 뒤에야 붙는 연결 */
    async function startsDuring(clean: () => Promise<unknown>, between: () => Promise<unknown> = async () => undefined): Promise<void> {
        const held = hold('stopped');
        const cleaning = clean();
        await held.reached;
        await between();
        const n = clients.length;
        const fresh = send('connect');
        await until(() => clients.length === n + 1);
        held.release();
        await cleaning;
        await rest();
        clients[n].finish();
        expect(await fresh).toBe(200);
        expect([pool.get('u-1', 's') === (clients[n] as never), clients[n].disconnect.mock.calls.length]).toEqual([true, 0]);
    }
    const attach = async () => { const first = send('connect'); await until(() => clients.length === 1); clients[0].finish(); await first; };
    const addOther = () => pool.add('u-1', 's0', mockNewClient() as never);

    it('연결 해제', async () => {
        await attach();
        await startsDuring(() => send('disconnect'), async () => { expect(await send('disconnect')).toBe(200); });
    });

    it('여러 서버를 함께 놓을 때', async () => {
        addOther();
        await startsDuring(() => mcpToolRuntime.releaseServers('u-1', ['s0', 's']));
    });

    it('설정이 바뀐 여러 서버를 다시 띄울 때', async () => {
        addOther();
        await startsDuring(() => mcpToolRuntime.connectServers!('u-1', [], releaseClock.now(), ['s0', 's']));
    });

    it('설치 적용이 감사 기록보다 먼저 옛 연결을 놓는다', async () => {
        registerToolRuntime(mcpToolRuntime);
        await attach();
        const closedAtAudit: number[] = [];
        mockAudit.mockImplementation(async () => { closedAtAudit.push(clients[0].disconnect.mock.calls.length); });
        await new InstallService({} as never).applyPlan({ userId: 'u-1', planId: 'p' } as never);
        mockAudit.mockImplementation(async () => undefined);
        expect(closedAtAudit[0]).toBe(1);
        resetToolRuntime();
    });

    it('막 붙어 기록 중인 연결도 한 번만 닫는다', async () => {
        const starting = send('connect');
        await until(() => clients.length === 1);
        const held = hold('running');
        clients[0].finish();
        await held.reached;
        const ending = send('disconnect');
        await rest();
        held.release();
        expect(await ending).toBe(200);
        await starting;
        expect([clients[0].disconnect.mock.calls.length, pool.has('u-1', 's')]).toEqual([1, false]);
    });
});
