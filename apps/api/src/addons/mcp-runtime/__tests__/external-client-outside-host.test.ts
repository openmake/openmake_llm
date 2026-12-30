/**
 * ExternalMCPClient.runsOutsideHost — 서버가 도는 곳은 실제로 띄운 방식(docker 로 감쌌는지)과 연결한 주소로 정한다.
 * 샌드박스 명령 조립은 진짜를 쓴다 — 설정의 글자가 같아도 docker 로 감싸지 못했으면 아니다.
 */
import type { SandboxConfig } from '../sandbox-docker';

let mockConnectError: Error | null = null;
class FakeClient {
    onclose?: () => void;
    connect = jest.fn(async (_transport: unknown) => { if (mockConnectError) throw mockConnectError; });
    listTools = jest.fn(async () => ({ tools: [] }));
    close = jest.fn(async () => undefined);
}
jest.mock('@modelcontextprotocol/client', () => ({
    Client: FakeClient,
    StreamableHTTPClientTransport: class {},
    SSEClientTransport: class {},
}));
const mockSpawned: Array<{ command: string }> = [];
jest.mock('@modelcontextprotocol/client/stdio', () => ({
    StdioClientTransport: class { stderr = null; constructor(p: { command: string }) { mockSpawned.push(p); } },
}));
let mockSandbox: Partial<SandboxConfig> = {};
jest.mock('../sandbox-egress', () => ({
    prepareSandboxConfig: async () => ({ ...jest.requireActual('../sandbox-docker').defaultSandboxConfig(), ...mockSandbox }),
}));
jest.mock('../oauth-provider', () => ({ McpOAuthProvider: class {} }));
const mockAnotherHost = jest.fn(async (_url: string) => true);
jest.mock('../server-location', () => ({ runsOnAnotherHost: (url: string) => mockAnotherHost(url) }));

import { ExternalMCPClient } from '../external-client';
import type { MCPServerConfig } from '../../../tool-contract/types';

const DOCKER = { enabled: true, dockerPath: '/usr/bin/docker' };
const make = (extra: Record<string, unknown>) =>
    new ExternalMCPClient({ id: 's1', name: 'x', transport_type: 'stdio', command: 'node', args: ['cli.js'], ...extra } as unknown as MCPServerConfig);

beforeEach(() => {
    mockConnectError = null;
    mockSpawned.length = 0;
    mockSandbox = DOCKER;
    mockAnotherHost.mockReset().mockResolvedValue(true);
});

describe('ExternalMCPClient.runsOutsideHost', () => {
    it('docker 로 감싼 stdio 서버는 연결된 동안만 참이다', async () => {
        const c = make({});
        expect(c.runsOutsideHost()).toBe(false);
        await c.connect();
        expect(mockSpawned[0].command).toBe('/usr/bin/docker');
        expect(c.runsOutsideHost()).toBe(true);
        await c.disconnect();
        expect(c.runsOutsideHost()).toBe(false);
    });

    it.each<[string, Partial<SandboxConfig>, Record<string, unknown>]>([
        ['격리를 끈 배포의 전역 서버', { enabled: false, dockerPath: null }, {}],
        ['호스트 실행을 고른 전역 서버', DOCKER, { sandbox_network: 'host' }],
    ])('서버에서 바로 도는 stdio 서버는 거짓이다 — %s', async (_label, sandbox, extra) => {
        mockSandbox = sandbox;
        const c = make(extra);
        await c.connect();
        expect(mockSpawned[0].command).toBe('node');
        expect(c.runsOutsideHost()).toBe(false);
    });

    it.each(['sse', 'streamable-http'])('원격(%s) 서버는 연결한 주소가 답한다', async (transport_type) => {
        const remote = { transport_type, command: undefined, url: 'https://mcp.example.com/mcp' };
        const far = make(remote);
        await far.connect();
        expect(mockAnotherHost).toHaveBeenCalledWith('https://mcp.example.com/mcp');
        expect(far.runsOutsideHost()).toBe(true);

        mockAnotherHost.mockResolvedValue(false);
        const near = make(remote);
        await near.connect();
        expect(near.runsOutsideHost()).toBe(false);
    });

    it('다시 연결할 때마다 새로 정한다', async () => {
        const c = make({});
        await c.connect();
        await c.disconnect();
        mockSandbox = { enabled: false, dockerPath: null };
        await c.connect();
        expect(c.runsOutsideHost()).toBe(false);
    });

    it('연결에 실패한 서버는 거짓이다', async () => {
        mockConnectError = new Error('Connection closed');
        const c = make({});
        await expect(c.connect()).rejects.toThrow();
        expect(c.runsOutsideHost()).toBe(false);
    });
});
