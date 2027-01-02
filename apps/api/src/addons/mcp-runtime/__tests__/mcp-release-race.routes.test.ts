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
const server = { id: 's', user_id: 'u-1' as string | null, name: 'notes', transport_type: 'stdio', command: 'npx', args: [], visibility: 'user_private', enabled: true, auto_spawn: true, env: null, status: 'active' };
/** 다음 한 번의 조회를 붙든다 */
type Held = 'listUserServers' | 'getServerById' | 'getServerStatus' | 'deleteMcpServer';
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
const mockRepo = {
    getServerById: () => mockRead('getServerById', () => ({ ...server })), getServerStatus: () => mockRead('getServerStatus', () => server.status),
    listUserServers: () => mockRead('listUserServers', () => [{ ...server }]), decryptEnvForSpawn: async () => ({}), recordInstanceTransition: async () => undefined, getCatalogToolAllowlist: async () => null,
};
jest.mock('../data/mcp-catalog-repository', () => ({ McpCatalogRepository: jest.fn(() => mockRepo) }));
jest.mock('../data/mcp-server-repository', () => ({
    McpServerRepository: jest.fn(() => ({ getMcpServerById: async () => ({ ...server }), deleteMcpServer: () => mockRead('deleteMcpServer', () => true) })),
}));
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool: () => ({ query: async () => ({ rows: [] }) }) }) }));
jest.mock('../sandbox-bootstrap', () => ({ ...jest.requireActual('../sandbox-bootstrap'), removeSandboxCacheVolume: jest.fn(async () => false) }));
const mockLive = { registry: null as unknown, supervisor: null as unknown };
jest.mock('../index', () => ({ getUnifiedMCPClient: () => ({ getServerRegistry: () => mockLive.registry }) }));
jest.mock('../lifecycle-supervisor', () => ({ ...jest.requireActual('../lifecycle-supervisor'), getLifecycleSupervisor: () => mockLive.supervisor }));

import express from 'express';
import request from 'supertest';
import { errorHandler } from '../../../utils/error-handler';
import { MCPLifecycleSupervisor } from '../lifecycle-supervisor';
import { mcpCatalogRouter } from '../routes/mcp-catalog.routes';
import { mcpRouter } from '../routes/mcp.routes';
import { MCPServerRegistry } from '../server-registry';
import { UserMCPPool } from '../user-pool';

const app = express();
app.use(express.json());
app.use('/api/mcp', mcpCatalogRouter, mcpRouter);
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
    Object.assign(server, { user_id: 'u-1', visibility: 'user_private', enabled: true, status: 'active' });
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
