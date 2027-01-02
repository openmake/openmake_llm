/**
 * 연결 실패의 글 — 상대 서버가 남긴 글은 전역 서버는 관리자에게만, 사용자 서버는 그 소유자와 관리자에게만 나가고
 * 그 밖의 사람에게는 원인 코드와 정해진 글만 나간다. 소유자는 로그인한 사용자와 서버 행으로 정한다.
 */
const viewer = { id: 'u-1', role: 'user' };
jest.mock('../../../auth', () => ({
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { ...viewer }; next(); },
    optionalAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
const SECRET = '/srv/private/config.json opaque-value-1234';
const RAW = `Connection closed — stderr: cannot read ${SECRET}`;
const failed = { serverId: 's', serverName: 'notes', status: 'error', toolCount: 0, error: RAW };
const registry = { getAllStatuses: (): unknown[] => [], getServerStatus: (): unknown => undefined, getStarting: (): unknown => undefined };
jest.mock('../index', () => ({ getUnifiedMCPClient: () => ({ getServerRegistry: () => registry }) }));
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool: () => ({}) }) }));
const server = { id: 's', user_id: 'u-1' as string | null, name: 'notes', transport_type: 'stdio', visibility: 'user_private', enabled: true, auto_spawn: true, env: null };
const errors = new Map<string, { message: string; at: string }>();
const AT = '2027-01-02T10:00:00.000Z';
const note = (status: string, last_error: string | null) => ({ id: status, mcp_server_id: 's', status, last_error });
const instances = [note('crashed', `[process_exited] ${RAW}`), note('crashed', `exit code=1 reason=${SECRET}`), note('stopped', `service shutdown: ${SECRET}`), note('running', null)];
jest.mock('../data/mcp-catalog-repository', () => ({
    McpCatalogRepository: jest.fn().mockImplementation(() => ({
        listUserServers: async () => [server], getServerById: async () => server, getServerStatus: async () => 'active', getLatestConnectErrors: async () => errors,
        listInstances: async () => instances, getServerInstanceMetrics: async () => ({ currentRunning: 0, lastErrorAt: AT, lastErrorMessage: `[timeout] ${SECRET}` }),
        recordInstanceTransition: async () => undefined,
    })),
}));
jest.mock('../data/mcp-oauth-repository', () => ({ McpOAuthRepository: jest.fn().mockImplementation(() => ({ listConnectedServerIds: async () => new Set() })) }));
jest.mock('../data/mcp-negotiation-repository', () => ({ McpNegotiationRepository: jest.fn().mockImplementation(() => ({ extensionsByServerIds: async () => new Map() })) }));
const supervisor = { spawnUserServer: jest.fn(), getUserClient: () => undefined, getStarting: () => undefined };
jest.mock('../lifecycle-supervisor', () => ({ getLifecycleSupervisor: () => supervisor }));
const connectGlobal = jest.fn();
jest.mock('../routes/mcp-global-connect', () => ({ connectGlobalServer: (...a: unknown[]) => connectGlobal(...a) }));
jest.mock('../sandbox-bootstrap', () => ({ removeSandboxCacheVolume: jest.fn(async () => false) }));

import express from 'express';
import request from 'supertest';
import { AppError, errorHandler } from '../../../utils/error-handler';
import { connectFailure } from '../connect-error';
import { mcpCatalogRouter } from '../routes/mcp-catalog.routes';
import { mcpRouter } from '../routes/mcp.routes';

const app = express();
app.use('/api/mcp', mcpCatalogRouter, mcpRouter);
app.use(errorHandler);
const get = (path: string) => request(app).get(`/api/mcp/servers${path}`);
const post = (path: string) => request(app).post(`/api/mcp/servers/s/${path}`);
const TEXT = 'MCP 서버에 연결하지 못했습니다';
const forged = { role: 'admin', userId: 'u-1', user_id: 'u-1', isAdmin: true }; // 요청이 보낸 값 — 판정에 쓰지 않는다

beforeEach(() => {
    registry.getAllStatuses = () => []; registry.getServerStatus = () => undefined; registry.getStarting = () => undefined;
    errors.clear();
    supervisor.spawnUserServer.mockReset().mockImplementation(async () => { throw connectFailure(new Error(RAW), { remote: false }); });
    connectGlobal.mockReset().mockImplementation(async () => { throw connectFailure(new Error(RAW), { remote: false }); });
});

// 서버의 소유자는 u-1 이다. 전역 서버는 소유자 칸이 차 있어도 관리자만 원문을 본다.
describe.each([
    ['사용자 서버', '소유자', 'user_shared', 'u-1', 'user', true], ['사용자 서버', '다른 사용자', 'user_shared', 'u-2', 'user', false], ['사용자 서버', '관리자', 'user_shared', 'u-9', 'admin', true],
    ['전역 서버', '소유자', 'global', 'u-1', 'user', false], ['전역 서버', '다른 사용자', 'global', 'u-2', 'user', false], ['전역 서버', '관리자', 'global', 'u-9', 'admin', true],
])('%s — %s', (_kind, _name, visibility, id, role, raw) => {
    const manages = role === 'admin' || id === 'u-1';
    beforeEach(() => { Object.assign(viewer, { id, role }); Object.assign(server, { visibility }); });
    const seen = (body: unknown) => expect(JSON.stringify(body).includes('opaque-value-1234')).toBe(raw);

    it('목록 — 저장된 실패, 지금의 실패, 시작 직전의 실패', async () => {
        errors.set('s', { message: `[process_exited] ${RAW}`, at: AT });
        const stored = (await get('?role=admin&user_id=u-1')).body; seen(stored);
        expect(stored.data.servers[0]).toMatchObject({ connectionErrorCode: 'process_exited', connectionError: raw ? RAW : null });
        registry.getAllStatuses = () => [failed];
        const live = (await get('')).body; seen(live);
        expect(live.data.servers[0].connectionErrorCode).toBe('process_exited');
        registry.getAllStatuses = () => [];
        registry.getStarting = () => ({ phase: 'starting', startedAt: AT, previousError: RAW });
        const before = (await get('')).body; seen(before);
        expect(before.data.servers[0]).toMatchObject({ connectionStatus: 'connecting', connectionErrorCode: 'process_exited' });
    });

    it('상태 조회', async () => {
        registry.getServerStatus = () => failed;
        const { body } = await get('/s/status?role=admin&user_id=u-1'); seen(body);
        expect(body.data.status).toMatchObject(raw ? { status: 'error', error: RAW } : { status: 'error', error: TEXT, errorCode: 'process_exited' });
    });

    it.each(['connect', 'start'])('%s 요청의 실패', async (action) => {
        const { status, body } = await post(action).send(forged); seen(body);
        if (!manages) { expect(status).toBe(403); return; }
        expect([status, body.error.code, body.error.details.connectCode]).toEqual([424, 'MCP_CONNECT_FAILED', 'process_exited']);
        if (!raw) expect([body.error.message, body.error.details]).toEqual([TEXT, { connectCode: 'process_exited' }]);
    });

    it('/start 의 분류하지 못한 실패', async () => {
        const boom = async () => { throw new Error(RAW); };
        supervisor.spawnUserServer.mockImplementation(boom); connectGlobal.mockImplementation(boom);
        const { status, body } = await post('start').send(forged); seen(body);
        expect(status).toBe(manages ? 500 : 403);
        if (manages && !raw) expect(body.error).toBe(TEXT);
    });

    it('인스턴스 이력과 수치', async () => {
        const list = await get('/s/instances'); seen(list.body);
        const metrics = await get('/s/metrics'); seen(metrics.body);
        if (!manages) { expect([list.status, metrics.status]).toEqual([403, 403]); return; }
        if (raw) return;
        expect(list.body.data.instances.map((i: { last_error: string | null }) => i.last_error)).toEqual(['[process_exited]', '[unknown]', 'service shutdown', null]);
        expect(metrics.body.data.metrics).toMatchObject({ lastErrorAt: AT, lastErrorMessage: '[timeout]' });
    });
});

it('우리가 거절한 까닭은 누구에게나 그대로 보인다', async () => {
    Object.assign(viewer, { id: 'u-1', role: 'user' }); Object.assign(server, { visibility: 'global' });
    connectGlobal.mockImplementation(async () => { throw new AppError('꺼 둔 서버입니다', 409, true, 'MCP_SERVER_DISABLED'); });
    const { status, body } = await post('connect');
    expect([status, body.error.code, body.error.message]).toEqual([409, 'MCP_SERVER_DISABLED', '꺼 둔 서버입니다']);
});
