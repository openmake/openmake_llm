/**
 * 호출 하나의 대상 — 이름은 한 번만 풀고, 승인을 판정할 때 정한 서버(resolveCallServer)와 실제로 불리는 서버가 같다.
 * 도구 루프처럼 resolveCallName → resolveCallServer → executeTool 순서로 부르며, 사이에 서버 구성이 바뀌는 경우를 본다.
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
import { mcpToolRuntime } from '../runtime';
import { contributeBuiltInTools, resetBuiltInToolContributions } from '../../../runtime-ports/builtin-tool-contributions';
import type { MCPToolResult, ToolCallTarget } from '../../../tool-contract/types';

const USER = { userId: '3', role: 'user' as const };
const read = { name: 'read', description: '', inputSchema: { type: 'object' as const, properties: {} } };
const reply = (text: string, isError = false): MCPToolResult => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });
const textOf = (r: MCPToolResult): string => r.content.map((c) => ('text' in c ? c.text : '')).join('');
/** 호출이 닿은 서버 id */
const reached: string[] = [];

function addMine(serverId: string, name: string, over: { outside?: () => boolean; answer?: () => MCPToolResult } = {}): void {
    pool.add('3', serverId, {
        getStatus: () => ({ serverId, serverName: name, status: 'connected', toolCount: 1 }),
        getTools: () => [read],
        getConfig: () => ({ id: serverId, name, transport_type: 'stdio' }),
        callTool: async () => { reached.push(serverId); return over.answer?.() ?? reply('ran'); },
        disconnect: async () => undefined,
        ...(over.outside ? { runsOutsideHost: over.outside } : {}),
    } as unknown as ExternalMCPClient);
}
const addShared = (serverId: string, name: string): void => mockClient.getToolRouter()
    .registerExternalTools(serverId, name, [read], async () => { reached.push(serverId); return reply('ran'); });

const mcpCallHandler = mcpMetaTools.find((t) => t.tool.name === 'mcp_call')!.handler;
const judge = (name: string, args: Record<string, unknown> = {}) => mcpToolRuntime.resolveCallServer!('3', name, args);
const targetOf = async (name: string, args: Record<string, unknown> = {}): Promise<ToolCallTarget> => {
    const server = (await judge(name, args))!;
    return { serverId: server.serverId, toolName: server.toolName };
};
const execute = (name: string, target?: ToolCallTarget, args: Record<string, unknown> = {}) =>
    mcpToolRuntime.executeTool(name, args, USER as never, { nameResolved: true, ...(target ? { target } : {}) });

beforeEach(async () => {
    await pool.closeAll();
    reached.length = 0;
    ensureUserServers.mockReset().mockResolvedValue(undefined);
    mockClient = new UnifiedMCPClient();
    contributeBuiltInTools('mcp-runtime', mcpMetaTools);
});
afterEach(() => resetBuiltInToolContributions());

describe('승인 판정이 보는 서버', () => {
    it('이미 푼 이름을 다시 풀지 않는다 — 그 사이 뜬 다른 이름의 서버로 답하지 않는다', async () => {
        const name = await mcpToolRuntime.resolveCallName!('3', 'files::read');
        expect(name).toBe('files::read');
        addMine('mcp-ext', 'ext-files');
        expect(await judge(name)).toBeNull();
        // 처음부터 떠 있었으면 이름부터 그 서버의 것으로 풀린다
        expect(await judge(await mcpToolRuntime.resolveCallName!('3', 'files::read'))).toMatchObject({ serverId: 'mcp-ext' });
    });

    it('쉬던 서버를 띄우지 않는다', async () => {
        for (const [name, args] of [['mcp__files__read', {}], ['files::read', {}], ['mcp_call', { server: 'files', tool: 'read' }]] as const) {
            expect(await judge(name, args)).toBeNull();
        }
        expect(ensureUserServers).not.toHaveBeenCalled();
    });
});

describe('판정한 서버로만 간다', () => {
    /** 같은 이름의 다른 서버로 바뀌는 경우들 */
    const SWAPS: Array<[string, () => void, () => Promise<void>]> = [
        ['내 서버를 지우고 같은 이름으로 다시 설치', () => addMine('mcp-a', 'files'), async () => { await pool.remove('3', 'mcp-a'); addMine('mcp-b', 'files'); }],
        ['내 서버가 사라지고 같은 이름의 전역 서버만 남음', () => addMine('mcp-a', 'files'), async () => { await pool.remove('3', 'mcp-a'); addShared('srv-g', 'files'); }],
        ['전역 서버와 같은 이름의 내 서버가 뜸', () => addShared('srv-g', 'files'), async () => addMine('mcp-b', 'files')],
    ];

    it.each(SWAPS)('직접 호출 — %s', async (_label, before, after) => {
        before();
        const target = await targetOf('files::read');
        await after();
        const r = await execute('files::read', target);
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('서버 연결이 바뀌어');
        expect(reached).toEqual([]);
        // 다시 판정하면 지금 서버로 간다
        const again = await targetOf('files::read');
        expect(textOf(await execute('files::read', again))).toBe('ran');
        expect(reached).toEqual([again.serverId]);
    });

    it.each(SWAPS)('mcp_call — %s', async (_label, before, after) => {
        before();
        const args = { server: 'files', tool: 'read', args: {} };
        const target = await targetOf('mcp_call', args);
        await after();
        const r = await mcpCallHandler(args, USER, { target });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('서버 연결이 바뀌어');
        expect(reached).toEqual([]);
    });

    it('같은 서버가 다시 이어진 것이면 부른다', async () => {
        addMine('mcp-a', 'files');
        const target = await targetOf('files::read');
        await pool.remove('3', 'mcp-a');
        ensureUserServers.mockImplementation(async () => addMine('mcp-a', 'files'));
        expect(textOf(await execute('files::read', target))).toBe('ran');
        expect(reached).toEqual(['mcp-a']);
    });

    it('mcp_call 은 판정할 때 푼 안쪽 이름을 쓴다 — 실행할 때 다시 풀지 않는다', async () => {
        addMine('mcp-ext', 'ext-files');
        const router = mockClient.getToolRouter();
        jest.spyOn(router, 'getUserPoolToolGroups').mockReturnValue([{ displayName: 'files', tools: [], shortNames: [] }]);
        const args = { server: 'files', tool: 'read', args: {} };
        const target = await targetOf('mcp_call', args);
        expect(target).toEqual({ serverId: 'mcp-ext', toolName: 'ext-files::read' });
        addMine('mcp-files', 'files');
        const resolveName = jest.spyOn(router, 'resolveToolName');
        // 도구 루프가 부르는 길 그대로 — 바깥 mcp_call 의 target 이 안쪽 호출까지 이어진다
        expect(textOf(await mcpToolRuntime.executeTool('mcp_call', args, USER as never, { nameResolved: true, target }))).toBe('ran');
        expect(resolveName).not.toHaveBeenCalled();
        expect(reached).toEqual(['mcp-ext']);
    });

    it('끊겨서 다시 띄웠을 때 같은 이름의 다른 서버면 재시도하지 않는다', async () => {
        addMine('mcp-a', 'files', { answer: () => reply('Not connected', true) });
        ensureUserServers.mockImplementation(async () => addMine('mcp-b', 'files'));
        expect((await execute('files::read')).isError).toBe(true);
        expect(reached).toEqual(['mcp-a']);
    });

    it('경로 인자를 어느 서버 기준으로 볼지 정한 뒤 다른 서버로 바뀌면 부르지 않는다', async () => {
        const outside = (): boolean => true;
        addMine('mcp-a', 'files', { outside: () => { void pool.remove('3', 'mcp-a'); addMine('mcp-b', 'files', { outside }); return true; } });
        const r = await execute('files::read', undefined, { path: 'a.txt' });
        expect(r.isError).toBe(true);
        expect(reached).toEqual([]);
        expect(textOf(await execute('files::read', undefined, { path: 'a.txt' }))).toBe('ran');
        expect(reached).toEqual(['mcp-b']);
    });
});
