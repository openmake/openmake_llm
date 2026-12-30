/**
 * 외부 MCP 도구의 경로 인자 — 컨테이너 안·다른 장비에서 도는 서버에는 그대로, 서버에서 바로 도는 서버와 내장 도구에는
 * 사용자 폴더 기준으로 바꿔서 넘긴다. 직접 호출·별칭·mcp_call 이 같은 규칙이고, 고른 뒤 갈 곳이 바뀌면 부르지 않는다.
 */
import { UserMCPPool } from '../user-pool';
import type { ExternalMCPClient } from '../external-client';

const pool = new UserMCPPool();
const ensureUserServers = jest.fn(async (): Promise<void> => undefined);
jest.mock('../../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../user-pool', () => ({ ...jest.requireActual('../user-pool'), getUserMCPPool: () => pool }));
jest.mock('../lifecycle-supervisor', () => ({ getLifecycleSupervisor: () => ({ ensureUserServers }) }));
let mockClient: import('../unified-client').UnifiedMCPClient;
jest.mock('../unified-client', () => ({ ...jest.requireActual('../unified-client'), getUnifiedMCPClient: () => mockClient }));

import { UnifiedMCPClient } from '../unified-client';
import { mcpMetaTools } from '../mcp-meta-tools';
import { MCPServerRegistry } from '../server-registry';
import { UserSandbox } from '../../../tool-contract/user-sandbox';
import type { MCPTool, MCPToolResult } from '../../../tool-contract/types';

const USER = { userId: '3', role: 'user' as const };
const read: MCPTool = { name: 'read', description: '', inputSchema: { type: 'object', properties: {} } };
const ok = (): MCPToolResult => ({ content: [{ type: 'text', text: 'ran' }] });
const textOf = (r: MCPToolResult): string => r.content.map((c) => ('text' in c ? c.text : '')).join('');
/** 서버가 받은 인자 */
const received: Array<{ at: string; args: Record<string, unknown> }> = [];

interface Fake { outside?: boolean | (() => boolean); status?: string; reply?: () => MCPToolResult }
function addMine(name: string, { outside, status = 'connected', reply = ok }: Fake = {}): void {
    pool.add('3', `mcp-${name}`, {
        getStatus: () => ({ serverId: `mcp-${name}`, serverName: name, status, toolCount: 1 }),
        getTools: () => [read],
        getConfig: () => ({ id: `mcp-${name}`, name, transport_type: 'stdio' }),
        callTool: async (_n: string, args: Record<string, unknown>) => { received.push({ at: `mine:${name}`, args }); return reply(); },
        disconnect: async () => undefined,
        ...(outside === undefined ? {} : { runsOutsideHost: typeof outside === 'function' ? outside : () => outside }),
    } as unknown as ExternalMCPClient);
}
function addShared(name: string, outside?: boolean): void {
    mockClient.getToolRouter().registerExternalTools(`srv-${name}`, name, [read],
        async (_n, args) => { received.push({ at: `shared:${name}`, args }); return ok(); },
        undefined, outside === undefined ? undefined : () => outside);
}

const mcpCall = mcpMetaTools.find((t) => t.tool.name === 'mcp_call')!.handler;
const VIA: Array<[string, (server: string, args: Record<string, unknown>) => Promise<MCPToolResult>]> = [
    ['직접 호출', (server, args) => mockClient.executeToolWithContext(`${server}::read`, args, USER as never)],
    ['별칭 호출', (server, args) => mockClient.executeToolWithContext(`mcp__${server}__read`, args, USER as never)],
    ['mcp_call', (server, args) => mcpCall({ server, tool: 'read', args }, USER)],
];

let resolve: jest.SpyInstance;
beforeEach(async () => {
    await pool.closeAll();
    received.length = 0;
    ensureUserServers.mockReset().mockResolvedValue(undefined);
    mockClient = new UnifiedMCPClient();
    resolve = jest.spyOn(UserSandbox, 'resolvePath').mockImplementation((_u, p) => (p.startsWith('/') ? null : `/sandbox/${p}`));
});
afterEach(() => resolve.mockRestore());

describe.each(VIA)('경로 인자 — %s', (_via, call) => {
    it.each<['mine' | 'shared', () => void]>([
        ['mine', () => addMine('repo', { outside: true })],
        ['shared', () => addShared('repo', true)],
    ])('컨테이너 안이나 다른 장비에서 도는 서버(%s)에는 그대로 간다', async (at, add) => {
        add();
        for (const path of ['src/index.ts', '/docs/readme.md']) {
            expect(textOf(await call('repo', { path }))).toBe('ran');
        }
        expect(received).toEqual([
            { at: `${at}:repo`, args: { path: 'src/index.ts' } },
            { at: `${at}:repo`, args: { path: '/docs/readme.md' } },
        ]);
    });

    it.each<[string, 'mine' | 'shared', () => void]>([
        ['서버에서 바로 도는 전역 서버', 'shared', () => addShared('repo', false)],
        ['도는 곳을 답하지 않는 전역 서버', 'shared', () => addShared('repo')],
        ['서버에서 바로 도는 사용자 서버', 'mine', () => addMine('repo', { outside: false })],
        ['도는 곳을 답하지 않는 사용자 서버', 'mine', () => addMine('repo')],
        ['확인이 실패하는 사용자 서버', 'mine', () => addMine('repo', { outside: () => { throw new Error('x'); } })],
    ])('%s는 사용자 폴더 기준으로 바꾸고 밖은 부르지 않는다', async (_label, at, add) => {
        add();
        const inside = await call('repo', { path: 'a.txt' });
        expect(textOf(inside)).toBe('ran');
        const out = await call('repo', { path: '/docs/readme.md' });
        expect(out.isError).toBe(true);
        expect(textOf(out)).toContain('차단된 경로 인자: path');
        expect(received).toEqual([{ at: `${at}:repo`, args: { path: '/sandbox/a.txt' } }]);
    });

    it('그대로 넘기는 서버도 다른 인자 검사는 받는다', async () => {
        addMine('repo', { outside: true });
        const r = await call('repo', { path: 'a.txt', opts: { command: 'a && b' } });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('[shell]');
        expect(received).toEqual([]);
    });
});

describe('경로 인자 — 갈 곳', () => {
    const direct = VIA[0][1];

    it('이름이 같으면 실제로 불리는 사용자 서버가 정한다', async () => {
        addShared('repo', true);
        addMine('repo', { outside: false });
        await direct('repo', { path: 'a.txt' });
        expect(received).toEqual([{ at: 'mine:repo', args: { path: '/sandbox/a.txt' } }]);
    });

    it('쉬던 사용자 서버는 다시 띄운 뒤 그 서버로 정한다', async () => {
        addMine('repo', { outside: true, status: 'disconnected' });
        ensureUserServers.mockImplementation(async () => { addMine('repo', { outside: true }); });
        await direct('repo', { path: '/docs/readme.md' });
        expect(received).toEqual([{ at: 'mine:repo', args: { path: '/docs/readme.md' } }]);
        expect(ensureUserServers).toHaveBeenCalledTimes(1);
    });

    it('다른 인자로 막힐 호출은 쉬던 서버를 띄우지 않는다', async () => {
        const r = await direct('repo', { path: 'a.txt', command: 'a && b' });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('[shell]');
        expect(ensureUserServers).not.toHaveBeenCalled();
    });

    it('정한 뒤 갈 곳이 서버에서 바로 도는 서버로 바뀌면 부르지 않는다', async () => {
        const answers = [true, false];
        addMine('repo', { outside: () => answers.shift() ?? false });
        const r = await direct('repo', { path: '/docs/readme.md' });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('서버 연결이 바뀌어');
        expect(received).toEqual([]);
    });

    it('전역 서버로 넘어간 호출도 부르기 직전에 다시 본다', async () => {
        addShared('repo', false);
        const r = await mockClient.getToolRouter().executeTool('repo::read', { path: '/docs/readme.md' }, USER as never, { pathArgsAsIs: true });
        expect(r.isError).toBe(true);
        expect(received).toEqual([]);
    });

    it('끊겨서 다시 띄운 서버로 재시도할 때도 다시 본다', async () => {
        addMine('repo', { outside: true, reply: () => ({ content: [{ type: 'text', text: 'Not connected' }], isError: true }) });
        ensureUserServers.mockImplementation(async () => { addMine('repo', { outside: false }); });
        const r = await direct('repo', { path: '/docs/readme.md' });
        expect(r.isError).toBe(true);
        expect(received).toHaveLength(1);
    });

    it('내장 도구는 사용자 폴더 기준으로 바꾼다', async () => {
        const router = mockClient.getToolRouter();
        const run = jest.spyOn(router, 'executeTool').mockResolvedValue(ok());
        const name = mockClient.getToolList()[0];
        await mockClient.executeToolWithContext(name, { path: 'a.txt' }, USER as never);
        expect(run).toHaveBeenCalledWith(name, { path: '/sandbox/a.txt' }, USER, undefined);
        const out = await mockClient.executeToolWithContext(name, { path: '/docs/readme.md' }, USER as never);
        expect(out.isError).toBe(true);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('이미 중단된 호출은 서버를 띄우지 않는다', async () => {
        const signal = AbortSignal.abort();
        expect(await mockClient.getToolRouter().runsOutsideHost('repo::read', '3', { signal })).toBe(false);
        expect(ensureUserServers).not.toHaveBeenCalled();
    });

    it('전역 레지스트리는 연결한 클라이언트의 답을 라우터에 잇는다', async () => {
        const { ExternalMCPClient: Real } = jest.requireActual<typeof import('../external-client')>('../external-client');
        const connect = jest.spyOn(Real.prototype, 'connect').mockResolvedValue(undefined);
        const tools = jest.spyOn(Real.prototype, 'getTools').mockReturnValue([read]);
        const outside = jest.spyOn(Real.prototype, 'runsOutsideHost').mockReturnValue(true);
        try {
            const router = mockClient.getToolRouter();
            await new MCPServerRegistry(router).connectServer('srv-r', { id: 'srv-r', name: 'repo', transport_type: 'stdio', command: 'node' } as never);
            expect(await router.runsOutsideHost('repo::read')).toBe(true);
            outside.mockReturnValue(false);
            expect(await router.runsOutsideHost('repo::read')).toBe(false);
        } finally {
            connect.mockRestore(); tools.mockRestore(); outside.mockRestore();
        }
    });
});
