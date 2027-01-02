/**
 * 수동 연결의 진행 — 정한 시간까지만 기다리고(넘으면 202), 목록과 상태가 시작 중인 단계와 직전 실패를 말한다.
 */
jest.mock('../../../config/timeouts', () => ({ ...jest.requireActual('../../../config/timeouts'), MCP_CONNECT_REQUEST_WAIT_MS: 80 }));
jest.mock('../../../auth', () => ({
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { id: 'u-1', role: 'admin' }; next(); },
    optionalAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
interface Status { serverId: string; serverName: string; status: string; toolCount: number; error?: string }
const CONNECTED: Status = { serverId: 's', serverName: 'notes', status: 'connected', toolCount: 3 };
type Starting = { phase: string; startedAt: string; previousError?: string } | undefined;
const registry = { getAllStatuses: (): Status[] => [], getServerStatus: (): Status | undefined => undefined, getStarting: (): Starting => undefined };
jest.mock('../index', () => ({ getUnifiedMCPClient: () => ({ getServerRegistry: () => registry }) }));
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool: () => ({}) }) }));
const target = { current: {} as Record<string, unknown> };
const errors = new Map<string, { message: string; at: string }>();
jest.mock('../data/mcp-catalog-repository', () => ({
    McpCatalogRepository: jest.fn().mockImplementation(() => ({
        listUserServers: async () => [target.current], getServerById: async () => target.current, getServerStatus: async () => 'active', getLatestConnectErrors: async () => errors,
    })),
}));
jest.mock('../data/mcp-oauth-repository', () => ({ McpOAuthRepository: jest.fn().mockImplementation(() => ({ listConnectedServerIds: async () => new Set() })) }));
jest.mock('../data/mcp-negotiation-repository', () => ({ McpNegotiationRepository: jest.fn().mockImplementation(() => ({ extensionsByServerIds: async () => new Map() })) }));
const supervisor = {
    spawnUserServer: jest.fn(), getUserClient: (): { getStatus: () => Status } | undefined => undefined, getStarting: jest.fn((_u: string, _s: string): Starting => undefined),
};
jest.mock('../lifecycle-supervisor', () => ({ getLifecycleSupervisor: () => supervisor }));
const connectGlobal = jest.fn();
jest.mock('../routes/mcp-global-connect', () => ({ connectGlobalServer: (...a: unknown[]) => connectGlobal(...a) }));
jest.mock('../sandbox-bootstrap', () => ({ removeSandboxCacheVolume: jest.fn(async () => false) }));

import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../../../utils/error-handler';
import { connectFailure } from '../connect-error';
import { mcpRouter } from '../routes/mcp.routes';

const app = express();
app.use('/api/mcp', mcpRouter);
app.use(errorHandler);

const AT = '2027-01-02T10:00:00.000Z';
const own = { id: 's', user_id: 'u-1', name: 'notes', transport_type: 'stdio', visibility: 'user_private', enabled: true, auto_spawn: true, env: null };
const shared = { ...own, user_id: null, visibility: 'global' };
/** 시험이 끝내는 시작 */
const start = () => { let done!: (v: unknown) => void, fail!: (e: Error) => void; const run = new Promise((a, b) => { done = a; fail = b; }); run.catch(() => undefined); return { run, done, fail }; };
const connect = () => request(app).post('/api/mcp/servers/s/connect').send({});
const list = async () => (await request(app).get('/api/mcp/servers')).body.data.servers[0];
const status = async () => (await request(app).get('/api/mcp/servers/s/status')).body.data;

beforeEach(() => {
    target.current = own; errors.clear(); jest.clearAllMocks();
    registry.getAllStatuses = () => []; registry.getServerStatus = () => undefined; registry.getStarting = () => undefined;
    supervisor.getUserClient = () => undefined; supervisor.getStarting.mockReturnValue(undefined);
});

describe.each([
    ['내 서버', own, supervisor.spawnUserServer, { getStatus: () => CONNECTED }],
    ['전역 서버', shared, connectGlobal, CONNECTED],
])('POST /servers/:id/connect — %s', (_name, server, launch, connected) => {
    beforeEach(() => { target.current = server; });

    it('시간 안에 연결되면 200 과 연결 상태다', async () => {
        launch.mockResolvedValue(connected);
        const res = await connect();
        expect([res.status, res.body.data]).toEqual([200, { status: CONNECTED }]);
    });

    it('시간 안에 실패하면 그 실패로 답한다', async () => {
        launch.mockRejectedValue(connectFailure(new Error('boom')));
        const res = await connect();
        expect([res.status, res.body.error.code]).toEqual([424, 'MCP_CONNECT_FAILED']);
    });

    it.each(['done', 'fail'] as const)('시간을 넘기면 202 로 답하고 시작은 이어진다 — 그 뒤의 %s 은 응답과 무관하다', async (end) => {
        const s = start();
        launch.mockReturnValue(s.run);
        const starting = { phase: 'starting', startedAt: AT };
        if (server === own) supervisor.getStarting.mockReturnValue(starting); else registry.getStarting = () => starting;
        const res = await connect();
        expect(res.status).toBe(202);
        expect(res.body.data).toEqual({ status: { serverId: 's', serverName: 'notes', status: 'connecting', toolCount: 0 }, connecting: starting });
        if (end === 'done') s.done(connected); else s.fail(new Error('boom'));
        await new Promise((r) => { setImmediate(r); });
    });
});

it('요청이 끊겨도 시작을 멈추지 않는다', async () => {
    const s = start();
    supervisor.spawnUserServer.mockReturnValue(s.run);
    const http = createServer(app).listen(0, '127.0.0.1');
    await once(http, 'listening');
    const req = httpRequest({ port: (http.address() as AddressInfo).port, method: 'POST', path: '/api/mcp/servers/s/connect' });
    req.on('error', () => undefined); req.end();
    while (!supervisor.spawnUserServer.mock.calls.length) await new Promise((r) => { setTimeout(r, 2); });
    req.destroy();
    await new Promise((r) => { setTimeout(r, 120); });
    s.done({ getStatus: () => CONNECTED });
    await s.run;
    expect(supervisor.spawnUserServer).toHaveBeenCalledTimes(1);
    http.closeAllConnections(); http.close();
});

describe('시작 중인 서버의 목록과 상태', () => {
    it.each(['starting', 'waiting_install', 'installing'])('단계(%s)와 시작 시각을 알려 주고, 직전 실패를 함께 보인다', async (phase) => {
        supervisor.getStarting.mockReturnValue({ phase, startedAt: AT });
        errors.set('s', { message: '[timeout] too slow', at: AT });
        expect(await list()).toMatchObject({ connectionStatus: 'connecting', connecting: { phase, startedAt: AT }, connectionErrorCode: 'timeout', connectionError: 'too slow' });
        expect(await status()).toMatchObject({ status: { serverId: 's', status: 'connecting' }, connecting: { phase, startedAt: AT } });
        expect(supervisor.getStarting).toHaveBeenCalledWith('u-1', 's');
    });

    it('전역 서버의 직전 실패는 registry 가 든 것을 쓰고, 그대로 내보내지 않는다', async () => {
        target.current = shared;
        registry.getStarting = () => ({ phase: 'starting', startedAt: AT, previousError: 'boom' });
        const row = await list();
        expect(row).toMatchObject({ connectionStatus: 'connecting', connecting: { phase: 'starting', startedAt: AT }, connectionError: expect.stringContaining('boom') });
        expect(row.connecting).not.toHaveProperty('previousError');
        expect((await status()).connecting).toEqual({ phase: 'starting', startedAt: AT });
    });

    it('연결된 서버와 쉬는 서버는 시작 중이 아니다', async () => {
        expect(await list()).toMatchObject({ connectionStatus: 'disconnected', connecting: null });
        supervisor.getUserClient = () => ({ getStatus: () => CONNECTED });
        supervisor.getStarting.mockReturnValue({ phase: 'starting', startedAt: AT });
        expect(await list()).toMatchObject({ connectionStatus: 'connected', connecting: null });
        expect(await status()).toEqual(expect.objectContaining({ status: CONNECTED, connecting: null }));
    });
});
