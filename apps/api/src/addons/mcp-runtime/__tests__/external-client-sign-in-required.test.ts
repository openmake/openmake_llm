/**
 * ExternalMCPClient — 연결·도구 목록은 공개하고 호출에만 로그인을 요구하는 서버(2026-12-27, ruflo-ai-team).
 *
 * 연결은 살아 있어 status·error 로는 로그인이 필요한지 알 수 없었고, 화면에 [로그인] 이 나오지 않았다.
 * SDK 의 실제 인증 절차(401 → 보호 리소스 메타 → 동적 등록)를 태우려고 SDK 는 바꿔 끼우지 않는다.
 */
import http from 'http';
import type { AddressInfo } from 'net';

/** 저장소 없이 메모리에만 두는 OAuth provider */
class MemoryProvider {
    redirectUrl = 'https://chat.example.com/api/mcp/oauth/callback';
    clientMetadata = { client_name: 'test', redirect_uris: [this.redirectUrl] };
    private info: unknown;
    clientInformation = async () => this.info;
    saveClientInformation = async (info: unknown) => { this.info = info; };
    tokens = async () => undefined;
    saveTokens = async () => undefined;
    redirectToAuthorization = async () => undefined;
    saveCodeVerifier = async () => undefined;
    codeVerifier = async () => 'v';
}
jest.mock('../oauth-provider', () => ({ McpOAuthProvider: MemoryProvider }));
jest.mock('../connection-observer', () => ({ observeConnection: async () => undefined }));
jest.mock('../../../security/ssrf-guard', () => ({ createPinnedFetch: () => fetch }));

import { ExternalMCPClient } from '../external-client';
import type { MCPServerConfig } from '../../../tool-contract/types';

/** 동적 등록 응답 — 시험마다 바꾼다 */
let register: () => { status: number; body: unknown };
/** private_tool 이 로그인을 요구하는가 */
let locked: boolean;
let server: http.Server;
let origin: string;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
            res.writeHead(status, { 'content-type': 'application/json', ...headers });
            res.end(body === undefined ? '' : JSON.stringify(body));
        };
        let raw = '';
        req.on('data', (d) => { raw += d; });
        req.on('end', () => {
            if (req.url?.startsWith('/.well-known/oauth-protected-resource')) return send(200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
            if (req.url?.startsWith('/.well-known/')) {
                return send(200, {
                    issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`,
                    response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
                });
            }
            if (req.url === '/register') { const r = register(); return send(r.status, r.body); }
            if (req.method !== 'POST') return send(405, undefined);
            const m = JSON.parse(raw) as { id?: number; method: string; params?: { name?: string; protocolVersion?: string } };
            if (m.id === undefined) return send(202, undefined);
            const reply = (result: unknown) => send(200, { jsonrpc: '2.0', id: m.id, result });
            if (m.method === 'initialize') return reply({ protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'team', version: '1' } });
            if (m.method === 'tools/list') return reply({ tools: ['public_tool', 'private_tool', 'upstream_tool'].map((name) => ({ name, inputSchema: { type: 'object' } })) });
            if (m.params?.name === 'private_tool' && locked) {
                return send(401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` });
            }
            if (m.params?.name === 'upstream_tool') return send(200, { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'GitHub API returned 401 Unauthorized' } });
            return reply({ content: [{ type: 'text', text: 'ok' }] });
        });
    });
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections();
    await new Promise((done) => { server.close(done); });
});

let client: ExternalMCPClient;
beforeEach(async () => {
    locked = true;
    register = () => ({ status: 201, body: { client_id: 'c1', redirect_uris: ['https://chat.example.com/api/mcp/oauth/callback'] } });
    client = new ExternalMCPClient({ id: 'mcp_t', name: 'team', user_id: '3', transport_type: 'streamable-http', url: `${origin}/mcp` } as unknown as MCPServerConfig);
    await client.connect();
});
afterEach(async () => { await client.disconnect(); });

describe('ExternalMCPClient — 호출에만 로그인을 요구하는 서버', () => {
    it('로그인이 필요한 도구를 부르면 연결은 그대로 두고 로그인 필요를 알린다', async () => {
        expect(client.getStatus()).toMatchObject({ status: 'connected', toolCount: 3 });
        expect(client.getStatus().signInCode).toBeUndefined();
        expect((await client.callTool('private_tool', {})).isError).toBe(true);
        expect(client.getStatus()).toMatchObject({ status: 'connected', signInCode: 'auth_required' });
    });

    it('상대 인증 서버가 콜백 주소를 거절하면 그 사유로 알린다', async () => {
        register = () => ({ status: 400, body: { error: 'invalid_redirect_uri', error_description: 'redirect_uri is not on the allowlist for dynamic registration' } });
        await client.callTool('private_tool', {});
        expect(client.getStatus()).toMatchObject({ status: 'connected', signInCode: 'redirect_uri_not_allowed' });
    });

    it('공개 도구가 되는 것으로는 지우지 않고, 막혔던 도구가 되면 지운다', async () => {
        await client.callTool('private_tool', {});
        expect((await client.callTool('public_tool', {})).isError).toBeFalsy();
        expect(client.getStatus().signInCode).toBe('auth_required');
        locked = false;
        expect((await client.callTool('private_tool', {})).isError).toBeFalsy();
        expect(client.getStatus().signInCode).toBeUndefined();
    });

    it('도구가 전한 남의 서비스 401 은 이 서버의 로그인 문제가 아니다', async () => {
        expect((await client.callTool('upstream_tool', {})).isError).toBe(true);
        expect(client.getStatus().signInCode).toBeUndefined();
    });
});
