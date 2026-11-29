/**
 * 확장 플러그인 MCP 연결 — 2026-11-30 운영에서 설치한 2개가 모두 연결되지 않던 결함의 회귀 테스트.
 *  ① OAuth 콜백이 iss(RFC 9207)를 SDK 에 넘긴다(context7)  ② 플러그인 경로 변수(chrome-devtools-mcp)  ③ 시작 실패 원인 표시
 */
const auth = jest.fn(async (..._a: unknown[]) => 'AUTHORIZED');
class IssuerMismatchError extends Error {}
jest.mock('@modelcontextprotocol/client', () => ({ auth: (...a: unknown[]) => auth(...a), IssuerMismatchError }));
jest.mock('../../../auth', () => ({ requireAuth: (_q: unknown, _s: unknown, next: () => void) => next() }));
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool: () => ({}) }) }));
jest.mock('../data/mcp-catalog-repository', () => ({
    McpCatalogRepository: jest.fn().mockImplementation(() => ({ getServerById: async () => ({ id: 's1', name: 'context7', url: 'https://mcp.example.com/mcp' }) })),
}));
jest.mock('../oauth-provider', () => ({
    McpOAuthProvider: jest.fn().mockImplementation(() => ({ requestedScope: async () => undefined, invalidateCredentials: async () => undefined })),
    consumeMcpOAuthState: async () => ({ userId: '3', serverId: 's1' }),
}));
jest.mock('../lifecycle-supervisor', () => ({ getLifecycleSupervisor: () => null }));

import { mcpOAuthRouter } from '../routes/mcp-oauth.routes';
import { buildSandboxedCommand, buildSandboxedEnv, type SandboxConfig } from '../sandbox-docker';
import { classifyConnectError, parseConnectError, serializeConnectError, withStderrCause } from '../connect-error';
import { collectPlaceholderEnvKeys } from '../../../tool-contract/env-placeholder';
import { planMcpEntries } from '../../../agents/git-ingest/extension-component-plan';

async function callback(query: Record<string, unknown>): Promise<string> {
    const layer = (mcpOAuthRouter as any).stack.find((l: any) => l.route?.path === '/oauth/callback');
    const handle = layer.route.stack[layer.route.stack.length - 1].handle;
    let location = '';
    handle({ query, user: { id: '3' } }, { redirect: (u: string) => { location = u; } }, (e: unknown) => { throw e; });
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    return location;
}

describe('OAuth 콜백 iss', () => {
    beforeEach(() => auth.mockClear());

    it('콜백의 iss 를 auth() 에 그대로 넘긴다', async () => {
        expect(await callback({ code: 'c', state: 's', iss: 'https://clerk.example.com' })).toContain('mcpOauth=ok');
        expect(auth.mock.calls[0][1]).toMatchObject({ authorizationCode: 'c', iss: 'https://clerk.example.com' });
    });

    it('iss 가 없거나 문자열이 아니면 undefined — 검증은 SDK 가 한다', async () => {
        await callback({ code: 'c', state: 's', iss: ['a', 'b'] });
        expect((auth.mock.calls[0][1] as { iss?: string }).iss).toBeUndefined();
    });

    it('발급자 불일치는 사유를 구분해 돌려준다', async () => {
        auth.mockRejectedValueOnce(new IssuerMismatchError('Issuer mismatch'));
        expect(await callback({ code: 'c', state: 's', iss: 'https://evil.example' })).toContain('reason=issuer_mismatch');
    });
});

const cfg: SandboxConfig = {
    enabled: true, dockerPath: '/usr/local/bin/docker', image: 'img', cacheVolume: 'cache', memory: '512m', pidsLimit: 256,
    cpus: '1.0', user: '1000:1000', readonly: true, ownerPid: 1, userEgress: true, egress: { network: 'n', proxyUrl: 'http://p:1' },
};
const DATA = '${CLAUDE_PLUGIN_DATA}';
const input = (args: string[], env?: Record<string, string>) => ({ command: 'npx', args, serverId: 's1', ownerScope: 'user' as const, env });

describe('플러그인 경로 변수', () => {
    it('CLAUDE_PLUGIN_DATA 를 캐시 볼륨 경로로 바꾸고 디렉토리를 먼저 만든다', () => {
        const { args } = buildSandboxedCommand(input(['--prefix', DATA, 'chrome-devtools-mcp@1.14.0']), cfg);
        expect(args.slice(args.indexOf('img') + 1)).toEqual([
            'sh', '-c', 'mkdir -p "$1" && shift && exec "$@"', 'sh', '/home/node/.cache/plugin-data',
            'npx', '--prefix', '/home/node/.cache/plugin-data', 'chrome-devtools-mcp@1.14.0',
        ]);
        expect(args.join(' ')).not.toContain('CLAUDE_PLUGIN');
    });

    it('env 값도 바꾸고, 사용자 입력이 필요한 값으로 세지 않는다', () => {
        expect(buildSandboxedEnv(input([], { DIR: `${DATA}/x` })).DIR).toBe('/home/node/.cache/plugin-data/x');
        expect(collectPlaceholderEnvKeys({ DIR: DATA, KEY: '${API_KEY}' })).toEqual(['KEY']);
    });

    it('변수가 없으면 종전 명령 그대로', () => {
        const { args } = buildSandboxedCommand(input(['-y', 'pkg']), cfg);
        expect(args.slice(args.indexOf('img') + 1)).toEqual(['npx', '-y', 'pkg']);
    });

    it('값을 줄 수 없는 변수는 이름을 밝혀 거절하고 전용 코드로 분류한다', () => {
        let err: unknown;
        try { buildSandboxedCommand(input(['${CLAUDE_PLUGIN_ROOT}/server.js']), cfg); } catch (e) { err = e; }
        expect(classifyConnectError(err)).toEqual({ code: 'plugin_var_unsupported', message: 'PLUGIN_VAR_UNSUPPORTED: ${CLAUDE_PLUGIN_ROOT}' });
        // 격리 없이 실행하는 전역 서버엔 데이터 디렉토리를 줄 수 없다
        expect(() => buildSandboxedCommand({ ...input([DATA]), ownerScope: 'global', network: 'host' }, cfg)).toThrow('PLUGIN_VAR_UNSUPPORTED');
    });

    it('설치·미리보기에서 미리 경고한다', async () => {
        const warnings: string[] = [];
        const base = { transportType: 'stdio' as const };
        await planMcpEntries({ warnings } as never, [
            { ...base, name: 'a', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/s.js'] },
            { ...base, name: 'b', command: 'npx', args: ['--prefix', DATA, 'p'] },
        ] as never);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toMatch(/^MCP_PLUGIN_VAR_UNSUPPORTED: MCP 서버 'a'/);
    });
});

describe('시작 실패 원인', () => {
    const npmTail = [
        'npm error code ENOENT', 'npm error syscall lstat', "npm error path /home/node/x", 'npm error errno -2',
        "npm error enoent ENOENT: no such file or directory, lstat '/home/node/x'",
        'npm error enoent This is related to npm not being able to find a file.', 'npm error enoent',
        'npm error A complete log of this run can be found in: /home/node/.cache/x.log',
    ].join('\n');

    it('서버 출력에서 원인 줄을 골라 붙이고 process_exited 로 분류한다(저장 왕복 포함)', () => {
        const c = classifyConnectError(withStderrCause(new Error('Connection closed'), npmTail));
        expect(c.code).toBe('process_exited');
        expect(c.message).toContain("no such file or directory, lstat '/home/node/x'");
        expect(c.message).not.toMatch(/complete log|not being able/);
        expect(parseConnectError(serializeConnectError(c))).toEqual(c);
    });

    it('출력 속 403 이 로그인 필요로 바뀌지 않고, 앞부분의 시간 초과는 그대로다', () => {
        expect(classifyConnectError(withStderrCause(new Error('Connection closed'), 'npm error 403 Forbidden')).code).toBe('process_exited');
        expect(classifyConnectError(withStderrCause(new Error('Request timed out'), 'error: x')).code).toBe('timeout');
    });

    it('서버 env 값은 가리고, 오류 code 는 남기고, 출력이 없으면 원래 오류다', () => {
        const orig = Object.assign(new Error('Connection closed'), { code: 'X' });
        const e = withStderrCause(orig, 'Error: bad key my-secret-value', { KEY: 'my-secret-value' }) as Error & { code?: string };
        expect(e.message).toContain('bad key ***');
        expect(e.message).not.toContain('my-secret-value');
        expect(e.code).toBe('X');
        const nested = withStderrCause(orig, 'Error: abcdefgh', { A: 'abcdef', B: 'abcdefgh' }) as Error;
        expect(nested.message).toMatch(/Error: \*\*\*$/);
        expect(withStderrCause(orig, '  \n')).toBe(orig);
    });
});
