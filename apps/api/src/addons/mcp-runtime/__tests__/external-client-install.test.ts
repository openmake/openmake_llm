/**
 * ExternalMCPClient — 설치를 마치려고 띄울 때(installing)만 연결을 더 오래 기다리고, 샌드박스에도 그 표시를 넘긴다.
 */
const mockConnect = jest.fn(async (..._args: unknown[]) => undefined);
const mockBuildSandboxedCommand = jest.fn((p: { command: string; args: string[] }) => ({ sandboxed: false, command: p.command, args: p.args }));

jest.mock('@modelcontextprotocol/client', () => ({
    Client: class {
        connect = (...args: unknown[]) => mockConnect(...args);
        listTools = async () => ({ tools: [] });
        close = async () => undefined;
    },
    StreamableHTTPClientTransport: class {},
    SSEClientTransport: class {},
}));
jest.mock('@modelcontextprotocol/client/stdio', () => ({ StdioClientTransport: class { stderr = null; } }));
jest.mock('../sandbox-docker', () => ({ buildSandboxedCommand: (p: { command: string; args: string[] }) => mockBuildSandboxedCommand(p) }));
jest.mock('../sandbox-egress', () => ({ prepareSandboxConfig: async () => undefined }));
jest.mock('../oauth-provider', () => ({ McpOAuthProvider: class {} }));
jest.mock('../../../security/ssrf-guard', () => ({ createPinnedFetch: () => fetch }));

import { ExternalMCPClient } from '../external-client';
import { MCP_INSTALL_RECOVERY } from '../../../config/mcp-install-recovery';
import type { MCPServerConfig } from '../../../tool-contract/types';

const connect = (over: object): Promise<unknown> =>
    new ExternalMCPClient({ id: 's', name: 'x', transport_type: 'stdio', command: 'npx', args: ['-y', 'a'], startId: 'st-1', ...over } as unknown as MCPServerConfig).connect();

beforeEach(() => { mockConnect.mockClear(); mockBuildSandboxedCommand.mockClear(); });

describe('ExternalMCPClient — 설치를 마치려고 띄울 때', () => {
    it('연결 제한을 늘리고 installing·startId 를 샌드박스에 넘긴다', async () => {
        await connect({ installing: true });
        expect(mockConnect).toHaveBeenCalledWith(expect.anything(), { timeout: MCP_INSTALL_RECOVERY.CONNECT_TIMEOUT_MS });
        expect(MCP_INSTALL_RECOVERY.CONNECT_TIMEOUT_MS).toBeGreaterThan(60_000);
        expect(mockBuildSandboxedCommand.mock.calls[0][0]).toMatchObject({ installing: true, startId: 'st-1' });
    });

    it('평소에는 연결 제한을 바꾸지 않는다', async () => {
        await connect({});
        expect(mockConnect.mock.calls[0]).toHaveLength(1);
    });
});
