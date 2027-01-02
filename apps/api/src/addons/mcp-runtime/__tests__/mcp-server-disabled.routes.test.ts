/**
 * 꺼 둔 서버 — 끄면 떠 있는 연결을 닫고, 연결·시작 요청은 409 로 거절한다.
 * 종전에는 [연결]이 꺼 둔 서버를 그대로 띄워 "사용 안 함" 인데 도구가 제공됐다.
 */
const killUserServer = jest.fn(async (_userId: string, _id: string) => true);
const spawnUserServer = jest.fn(async (_userId: string, _id: string) => ({ getStatus: () => ({ status: 'connected' }) }));
const disconnectServer = jest.fn(async (_id: string) => undefined);
const setServerEnabled = jest.fn(async (_id: string, _enabled: boolean) => true);
const recordInstanceTransition = jest.fn(async () => undefined);
const extensionNetworkOpen = jest.fn(async () => true);
let row: Record<string, unknown> = {};

jest.mock('../../../auth', () => ({
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { id: 'a-1', role: 'admin' }; next(); },
    optionalAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../index', () => ({ getUnifiedMCPClient: () => ({ getServerRegistry: () => ({ now: () => 0, disconnectServer: (id: string) => disconnectServer(id) }) }) }));
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool: () => ({}) }) }));
jest.mock('../data/mcp-server-repository', () => ({ McpServerRepository: class { getMcpServerById = async () => row; } }));
jest.mock('../data/mcp-catalog-repository', () => ({
    McpCatalogRepository: class {
        getServerById = async () => row;
        getServerStatus = async () => 'active';
        setServerEnabled = (id: string, enabled: boolean) => setServerEnabled(id, enabled);
        recordInstanceTransition = () => recordInstanceTransition();
    },
}));
jest.mock('../../../runtime-ports/extension-remote-mcp', () => ({
    ...jest.requireActual('../../../runtime-ports/extension-remote-mcp'), extensionNetworkOpen: () => extensionNetworkOpen(),
}));
jest.mock('../data/mcp-oauth-repository', () => ({ McpOAuthRepository: jest.fn() }));
jest.mock('../lifecycle-supervisor', () => ({
    getLifecycleSupervisor: () => ({
        killUserServer: (u: string, id: string) => killUserServer(u, id),
        spawnUserServer: (u: string, id: string) => spawnUserServer(u, id),
    }),
}));

import express from 'express';
import request from 'supertest';
import { mcpRouter } from '../routes/mcp.routes';
import { mcpCatalogRouter } from '../routes/mcp-catalog.routes';
import { errorHandler } from '../../../utils/error-handler';
import { connectFailure } from '../connect-error';

const app = express();
app.use(express.json());
app.use('/api/mcp', mcpCatalogRouter);
app.use('/api/mcp', mcpRouter);
app.use(errorHandler);

const OWN = { id: 's-1', user_id: 'u-1', name: 's', visibility: 'user_private' };
const GLOBAL = { id: 's-1', user_id: null, name: 's', visibility: 'global' };
const toggle = (enabled: boolean) => request(app).patch('/api/mcp/servers/s-1/enabled').send({ enabled });

beforeEach(() => {
    jest.clearAllMocks();
    extensionNetworkOpen.mockResolvedValue(true);
});

describe('사용 안 함으로 바꾸면', () => {
    it('사용자 서버는 그 소유자의 풀에서 닫는다', async () => {
        row = { ...OWN, enabled: true };
        expect((await toggle(false)).status).toBe(200);
        expect(setServerEnabled).toHaveBeenCalledWith('s-1', false);
        expect(killUserServer.mock.calls).toEqual([['u-1', 's-1']]);
        expect(disconnectServer).not.toHaveBeenCalled();
    });

    it('전역 서버는 registry 의 연결을 닫는다', async () => {
        row = { ...GLOBAL, enabled: true };
        expect((await toggle(false)).status).toBe(200);
        expect(disconnectServer.mock.calls).toEqual([['s-1']]);
        expect(killUserServer).not.toHaveBeenCalled();
    });

    it('닫다가 실패해도 전환은 유지한다', async () => {
        row = { ...GLOBAL, enabled: true };
        disconnectServer.mockRejectedValueOnce(new Error('닫기 실패'));
        expect((await toggle(false)).status).toBe(200);
        expect(setServerEnabled).toHaveBeenCalledWith('s-1', false);
    });

    it('다시 켤 때는 아무 연결도 닫지 않는다', async () => {
        row = { ...OWN, enabled: false };
        expect((await toggle(true)).status).toBe(200);
        expect(setServerEnabled).toHaveBeenCalledWith('s-1', true);
        expect(killUserServer).not.toHaveBeenCalled();
        expect(disconnectServer).not.toHaveBeenCalled();
    });
});

it('확장의 네트워크 권한이 닫힌 원격 서버는 켜지 않는다 — 끄는 것은 언제나 된다', async () => {
    row = { ...OWN, enabled: false, transport_type: 'streamable-http', extension_id: 'ext-1' };
    extensionNetworkOpen.mockResolvedValue(false);
    const res = await toggle(true);
    expect([res.status, JSON.stringify(res.body).includes('PERMISSION_DENIED')]).toEqual([409, true]);
    expect(setServerEnabled).not.toHaveBeenCalled();
    expect((await toggle(false)).status).toBe(200);
    // 권한이 열렸거나, 네트워크 없이도 도는 stdio·단독 설치면 켠다
    for (const over of [{ transport_type: 'stdio' }, { extension_id: null }]) {
        row = { ...row, ...over };
        expect((await toggle(true)).status).toBe(200);
        row = { ...OWN, enabled: false, transport_type: 'streamable-http', extension_id: 'ext-1' };
    }
    extensionNetworkOpen.mockResolvedValue(true);
    expect((await toggle(true)).status).toBe(200);
});

it('승인 전 서버는 켜지 않는다 — 409, 연결도 건드리지 않는다', async () => {
    row = { ...OWN, enabled: false };
    setServerEnabled.mockResolvedValueOnce(false);
    const res = await toggle(true);
    expect([res.status, JSON.stringify(res.body).includes('MCP_SERVER_NOT_APPROVED')]).toEqual([409, true]);
    expect(killUserServer).not.toHaveBeenCalled();
});

describe('꺼 둔 서버의 시작·연결', () => {
    it.each([['사용자', OWN], ['전역', GLOBAL]])('%s 서버 — 시작을 409 로 거절하고 실패 이력을 남기지 않는다', async (_name, base) => {
        row = { ...base, enabled: false };
        const res = await request(app).post('/api/mcp/servers/s-1/start').send({});
        expect([res.status, JSON.stringify(res.body).includes('MCP_SERVER_DISABLED')]).toEqual([409, true]);
        expect(spawnUserServer).not.toHaveBeenCalled();
        expect(recordInstanceTransition).not.toHaveBeenCalled();
    });

    it('전역 서버 — 연결을 409 로 거절한다', async () => {
        row = { ...GLOBAL, enabled: false };
        const res = await request(app).post('/api/mcp/servers/s-1/connect').send({});
        expect([res.status, JSON.stringify(res.body).includes('MCP_SERVER_DISABLED')]).toEqual([409, true]);
    });
});

describe('연결하지 못한 서버', () => {
    const refused = () => connectFailure(Object.assign(new Error('Error POSTing to endpoint: <html>secret page</html>'), { status: 401, data: { status: 401 } }));

    // 상대의 401 이 우리 응답이 되면 화면이 로그인이 풀린 줄 알고 토큰을 갱신해 다시 보낸다
    it.each(['connect', 'start'])('%s — 상대의 상태 코드·본문이 아니라 424 와 사유로 답하고, 사유를 덮어쓰지 않는다', async (action) => {
        row = { ...OWN, enabled: true };
        spawnUserServer.mockRejectedValueOnce(refused());
        const res = await request(app).post(`/api/mcp/servers/s-1/${action}`).send({});
        expect([res.status, res.body.success, res.body.error?.code]).toEqual([424, false, 'MCP_CONNECT_FAILED']);
        expect(JSON.stringify(res.body)).not.toMatch(/<|secret page/);
        // 사유는 supervisor 가 기록했다 — 라우트가 다시 적으면 사유 코드가 지워진다
        expect(recordInstanceTransition).not.toHaveBeenCalled();
    });

    it('그 밖의 실패는 내부 문구를 보이지 않는다', async () => {
        row = { ...OWN, enabled: true };
        spawnUserServer.mockRejectedValueOnce(new Error('relation "mcp_servers" does not exist'));
        const res = await request(app).post('/api/mcp/servers/s-1/connect').send({});
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('mcp_servers');
    });
});
