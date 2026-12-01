/**
 * 로그인 시작 실패 — 상대가 준 본문(HTML 등)은 응답에 싣지 않고, 사유 코드와 할 일만 알린다.
 */
const mockAuth = jest.fn();
jest.mock('@modelcontextprotocol/client', () => ({ ...jest.requireActual('@modelcontextprotocol/client'), auth: (...a: unknown[]) => mockAuth(...a) }));
jest.mock('../data/mcp-catalog-repository', () => ({
    McpCatalogRepository: jest.fn().mockImplementation(() => ({
        getServerById: async () => ({ id: 's-1', user_id: 'u-1', name: 'docs', transport_type: 'streamable-http', url: 'https://mcp.example.com/mcp', visibility: 'user_private' }),
        getServerStatus: async () => 'active',
    })),
}));
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool: () => ({}) }) }));
jest.mock('../oauth-provider', () => ({
    McpOAuthProvider: jest.fn().mockImplementation(() => ({ requestedScope: async () => undefined, capturedAuthorizationUrl: undefined })),
    consumeMcpOAuthState: jest.fn(),
}));
jest.mock('../../../auth', () => ({
    requireAuth: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { id: 'u-1', role: 'user' }; next(); },
}));
const warn = jest.fn();
jest.mock('../../../utils/logger', () => ({ createLogger: () => ({ info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: (...a: unknown[]) => warn(...a) }) }));

import express from 'express';
import request from 'supertest';
import { RegistrationRejectedError } from '@modelcontextprotocol/client';
import { errorHandler } from '../../../utils/error-handler';
import { mcpOAuthRouter } from '../routes/mcp-oauth.routes';

const app = express();
app.use(express.json());
app.use('/api/mcp', mcpOAuthRouter);
app.use(errorHandler);
const start = () => request(app).post('/api/mcp/servers/s-1/oauth/start').send({});
const rejected = (status: number, body: string) => new RegistrationRejectedError({ status, body, submittedMetadata: { redirect_uris: [] } });
const PAGE = '<!DOCTYPE html><html><head><title>Access Denied</title></head><body>ref 18.2f <script>1</script></body></html>';

beforeEach(() => jest.clearAllMocks());

describe('POST /servers/:id/oauth/start — 시작하지 못했을 때', () => {
    it.each([
        ['등록 거절(HTML)', rejected(403, PAGE), 'MCP_SIGN_IN_UNSUPPORTED'],
        ['등록 주소 없음', rejected(404, 'Not Found'), 'MCP_SIGN_IN_UNSUPPORTED'],
        ['자동 등록을 받지 않는 인가 서버', new Error('Incompatible auth server: does not support dynamic client registration'), 'MCP_SIGN_IN_UNSUPPORTED'],
        ['등록 서버 장애', rejected(503, PAGE), 'MCP_SIGN_IN_FAILED'],
        ['등록 요청이 너무 잦음', rejected(429, 'slow down'), 'MCP_SIGN_IN_FAILED'],
        ['연결 실패', new TypeError('fetch failed'), 'MCP_SIGN_IN_UNREACHABLE'],
        ['시간 초과', new Error('The operation timed out'), 'MCP_SIGN_IN_UNREACHABLE'],
        ['그 밖', new Error(`unexpected ${PAGE}`), 'MCP_SIGN_IN_FAILED'],
        ['오류가 아닌 값', 'boom', 'MCP_SIGN_IN_FAILED'],
    ])('%s → 사유 코드, 상대의 본문은 없다', async (_name, error, code) => {
        mockAuth.mockRejectedValue(error);
        const res = await start();
        expect(res.status).toBe(424);
        expect(res.body.error).toMatchObject({ code, message: expect.stringMatching(/[가-힣]/) });
        expect(res.text).not.toMatch(/<|Access Denied|registration|unexpected|fetch/i);
        // 원인은 로그에 남는다 — HTML 본문은 빼고
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).not.toContain('<');
    });

    it('인가 주소를 만들지 못해도 같은 모양으로 알린다', async () => {
        mockAuth.mockResolvedValue('REDIRECT');
        const res = await start();
        expect(res.status).toBe(424);
        expect(res.body.error.code).toBe('MCP_SIGN_IN_FAILED');
    });

    it('이미 로그인돼 있으면 주소 없이 성공', async () => {
        mockAuth.mockResolvedValue('AUTHORIZED');
        const res = await start();
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ authorized: true, authorizationUrl: null });
    });
});
