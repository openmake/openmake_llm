/**
 * 외부 MCP 도구의 경로 인자 — 컨테이너 안·다른 장비에서 도는 서버에는 그대로, 서버에서 바로 도는 서버와 내장 도구에는
 * 사용자 폴더 기준으로 바꿔서 넘긴다. 직접 호출·별칭·mcp_call 이 같은 규칙이고, 고른 뒤 갈 곳이 바뀌면 부르지 않는다.
 */
import { releaseClock } from '../release-clock';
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
import { mcpToolRuntime } from '../runtime';
import { MCPServerRegistry } from '../server-registry';
import * as toolHealth from '../../../tool-contract/tool-health';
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

    it.each<[string, () => Record<string, unknown>]>([
        ['내부 전용 문맥', () => ({ egressInternalOnly: true })],
        ['역할이 모자란 호출', () => { process.env.MCP_RESTRICTED_SERVERS = 'repo:admin'; return {}; }],
        ['잠시 쉬는 도구', () => { jest.spyOn(toolHealth, 'getToolCircuitRetryAfterMs').mockReturnValue(1000); jest.spyOn(toolHealth, 'isToolCircuitOpen').mockReturnValue(true); return {}; }],
    ])('디스패처가 거절할 호출은 쉬던 서버를 띄우지 않는다 — %s', async (_label, setUp) => {
        const before = process.env.MCP_RESTRICTED_SERVERS;
        try {
            const context = { ...USER, ...setUp() };
            for (const run of [
                () => mockClient.executeToolWithContext('repo::read', { path: 'a.txt' }, context as never),
                () => mockClient.getToolRouter().destinationOf('repo::read', { path: 'a.txt' }, context as never).then((dest) => ({ isError: dest === undefined })),
            ]) expect((await run()).isError).toBe(true);
            expect(ensureUserServers).not.toHaveBeenCalled();
        } finally {
            jest.restoreAllMocks();
            if (before === undefined) delete process.env.MCP_RESTRICTED_SERVERS; else process.env.MCP_RESTRICTED_SERVERS = before;
        }
    });

    it('처음에 풀리지 않은 별칭도 중첩 인자까지 검사한다', async () => {
        // 첫 보장에서는 서버가 뜨지 않고 다음 보장에서 뜬다
        const appearsOnSecondTry = () => ensureUserServers.mockReset().mockResolvedValueOnce(undefined)
            .mockImplementation(async () => { addMine('repo', { outside: true }); });
        appearsOnSecondTry();
        const r = await VIA[1][1]('repo', { path: 'a.txt', opts: { command: 'a && b' } });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('[shell]');
        expect(received).toEqual([]);

        // 걸릴 것이 없는 인자여도 처음 본 이름으로 끝낸다 — 다음 호출에서 뜬 서버로 간다
        appearsOnSecondTry();
        const again = () => VIA[1][1]('repo', { path: 'a.txt', opts: { command: 'ls' } });
        expect((await again()).isError).toBe(true);
        expect(received).toEqual([]);
        expect(textOf(await again())).toBe('ran');
        expect(received).toEqual([{ at: 'mine:repo', args: { path: 'a.txt', opts: { command: 'ls' } } }]);
    });

    it.each<[string, () => Promise<MCPToolResult>]>([
        ['직접 호출', () => direct('files', { path: 'a.txt' })],
        ['mcp_call', async () => {
            // mcp_call 은 서버 그룹을 먼저 찾는다 — 도구 이름만 아직 모르는 상태로 만든다
            addMine('files');
            const router = mockClient.getToolRouter();
            jest.spyOn(router, 'knownToolNames').mockImplementation(async () => { await pool.remove('3', 'mcp-files', pool.get('3', 'mcp-files')!); return ['files::read']; });
            return VIA[2][1]('files', { path: 'a.txt' });
        }],
    ])('갈 곳을 보는 동안 다른 이름의 서버가 떠도 처음 본 이름만 부른다 — %s', async (_label, run) => {
        ensureUserServers.mockImplementation(async () => { addMine('ext-files', { outside: true }); });
        const r = await run();
        expect(ensureUserServers).toHaveBeenCalled();
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('files::read');
        expect(received).toEqual([]);
    });

    it('도구 루프가 승인까지 판정한 이름은 그 사이 뜬 서버의 이름으로 바꾸지 않는다', async () => {
        const judged = await mcpToolRuntime.resolveCallName!('3', 'files::read');
        expect(judged).toBe('files::read');
        addMine('ext-files', { outside: true });
        const r = await mcpToolRuntime.executeTool(judged, { path: 'a.txt' }, USER as never, { nameResolved: true });
        expect(r.isError).toBe(true);
        expect(received).toEqual([]);
        // 다시 부르면 처음부터 뜬 서버의 이름으로 판정한다
        expect(await mcpToolRuntime.resolveCallName!('3', 'files::read')).toBe('ext-files::read');
    });

    it('mcp_call 도 이어진 이름으로 검사하고 부른다', async () => {
        addMine('ext-files', { outside: true });
        const router = mockClient.getToolRouter();
        const [resolveName, run] = [jest.spyOn(router, 'resolveToolName'), jest.spyOn(router, 'executeTool')];
        jest.spyOn(router, 'getUserPoolToolGroups').mockReturnValue([{ displayName: 'files', tools: [] }] as never);
        expect(textOf(await VIA[2][1]('files', { path: 'a.txt' }))).toBe('ran');
        expect(resolveName).toHaveBeenCalledTimes(1);
        expect(run).toHaveBeenCalledWith('ext-files::read', expect.anything(), expect.anything(), expect.objectContaining({ nameResolved: true }));
        expect(received).toEqual([{ at: 'mine:ext-files', args: { path: 'a.txt' } }]);
    });

    it('내부 전용 문맥의 별칭 호출은 이름을 풀려고 쉬던 서버를 띄우지 않는다', async () => {
        const context = { ...USER, egressInternalOnly: true };
        const r = await mockClient.executeToolWithContext('mcp__repo__read', { path: 'a.txt' }, context as never);
        expect(r.isError).toBe(true);
        expect(r.denial?.kind).toBe('egress');
        expect(ensureUserServers).not.toHaveBeenCalled();
        expect(await mcpToolRuntime.resolveCallName!('3', 'mcp__repo__read', { startServers: false })).toBe('mcp__repo__read');
        expect(ensureUserServers).not.toHaveBeenCalled();
        await mcpToolRuntime.resolveCallName!('3', 'mcp__repo__read');
        expect(ensureUserServers).toHaveBeenCalledTimes(1);
    });

    it('풀린 별칭은 그 이름으로 끝까지 간다', async () => {
        addMine('repo', { outside: true });
        const resolveName = jest.spyOn(mockClient.getToolRouter(), 'resolveToolName');
        expect(textOf(await VIA[1][1]('repo', { path: 'a.txt' }))).toBe('ran');
        expect(resolveName).toHaveBeenCalledTimes(1);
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
        addMine('repo', { outside: true, reply: () => ({ content: [{ type: 'text', text: 'Not connected' }], isError: true, connectionLost: 'safe' }) });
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
        expect(run).toHaveBeenCalledWith(name, { path: '/sandbox/a.txt' }, USER, { nameResolved: true });
        const out = await mockClient.executeToolWithContext(name, { path: '/docs/readme.md' }, USER as never);
        expect(out.isError).toBe(true);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('이미 중단된 호출은 서버를 띄우지 않는다', async () => {
        const signal = AbortSignal.abort();
        expect(await mockClient.getToolRouter().destinationOf('repo::read', {}, USER as never, signal)).toBeUndefined();
        expect(ensureUserServers).not.toHaveBeenCalled();
    });

    it('전역 레지스트리는 연결한 클라이언트의 답을 라우터에 잇는다', async () => {
        const { ExternalMCPClient: Real } = jest.requireActual<typeof import('../external-client')>('../external-client');
        const connect = jest.spyOn(Real.prototype, 'connect').mockResolvedValue(undefined);
        const tools = jest.spyOn(Real.prototype, 'getTools').mockReturnValue([read]);
        const outside = jest.spyOn(Real.prototype, 'runsOutsideHost').mockReturnValue(true);
        try {
            const router = mockClient.getToolRouter();
            await new MCPServerRegistry(router).connectServer('srv-r', { id: 'srv-r', name: 'repo', transport_type: 'stdio', command: 'node' } as never, releaseClock.now());
            const dest = (await router.destinationOf('repo::read', {}))!;
            expect([dest.serverId, dest.outsideHost()]).toEqual(['srv-r', true]);
            outside.mockReturnValue(false);
            expect(dest.outsideHost()).toBe(false);
        } finally {
            connect.mockRestore(); tools.mockRestore(); outside.mockRestore();
        }
    });
});
