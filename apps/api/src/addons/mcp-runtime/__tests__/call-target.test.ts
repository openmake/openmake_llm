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
/** 저장된 서버 목록(mcp_servers) — 풀에 떠 있는지와 상관없다 */
const rows: Array<{ id: string; user_id: string | null; name: string; enabled: boolean }> = [];
const listUserServers = jest.fn(async (userId: string) => rows.filter((r) => r.user_id === userId || r.user_id === null));
jest.mock('../../../runtime-ports/db-access', () => ({ ...jest.requireActual('../../../runtime-ports/db-access'), getPool: () => ({}) }));
jest.mock('../data/mcp-catalog-repository', () => ({ ...jest.requireActual('../data/mcp-catalog-repository'), McpCatalogRepository: jest.fn(() => ({ listUserServers })) }));
jest.mock('../user-pool', () => ({ ...jest.requireActual('../user-pool'), getUserMCPPool: () => pool }));
jest.mock('../lifecycle-supervisor', () => ({ getLifecycleSupervisor: () => ({ ensureUserServers }) }));
let mockClient: import('../unified-client').UnifiedMCPClient;
jest.mock('../unified-client', () => ({ ...jest.requireActual('../unified-client'), getUnifiedMCPClient: () => mockClient }));

import { UnifiedMCPClient } from '../unified-client';
import { mcpMetaTools } from '../mcp-meta-tools';
import { mcpToolRuntime } from '../runtime';
import { contributeBuiltInTools, resetBuiltInToolContributions } from '../../../runtime-ports/builtin-tool-contributions';
import { approvedDestinationOf, resolvedCallOptions } from '../../../tool-contract/canonical-tool-name';
import { __resetCircuitsForTest } from '../../../tool-contract/tool-health';
import type { MCPToolResult, ToolCallTarget } from '../../../tool-contract/types';
import type { ToolCallServer } from '../../../runtime-ports/tool-runtime';

const USER = { userId: '3', role: 'user' as const };
const read = { name: 'read', description: '', inputSchema: { type: 'object' as const, properties: {} } };
/** 보내기 전에 연결이 끊겨 있었다 */
const lost = () => ({ ...reply('Not connected', true), connectionLost: 'safe' as const });
const reply = (text: string, isError = false): MCPToolResult => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });
const textOf = (r: MCPToolResult): string => r.content.map((c) => ('text' in c ? c.text : '')).join('');
/** 호출이 닿은 서버 id */
const reached: string[] = [];

/** 저장된 내 서버 — 이미 있으면 그대로 둔다 */
function saveMine(id: string, name: string, over: { userId?: string; enabled?: boolean } = {}): void {
    if (!rows.some((r) => r.id === id)) rows.push({ id, user_id: over.userId ?? '3', name, enabled: over.enabled ?? true });
}
function addMine(serverId: string, name: string, over: { outside?: () => boolean; answer?: () => MCPToolResult; tools?: string[] } = {}): void {
    saveMine(serverId, name);
    pool.add('3', serverId, {
        getStatus: () => ({ serverId, serverName: name, status: 'connected', toolCount: 1 }),
        getTools: () => (over.tools ?? ['read']).map((name) => ({ ...read, name })),
        getConfig: () => ({ id: serverId, name, transport_type: 'stdio' }),
        callTool: async () => { reached.push(serverId); return over.answer?.() ?? reply('ran'); },
        disconnect: async () => undefined,
        ...(over.outside ? { runsOutsideHost: over.outside } : {}),
    } as unknown as ExternalMCPClient);
}
/** 내 서버를 지운다 — 저장된 목록에서도 빠진다 */
async function removeMine(serverId: string): Promise<void> {
    rows.splice(rows.findIndex((r) => r.id === serverId), 1);
    await pool.remove('3', serverId, pool.get('3', serverId)!);
}
const addShared = (serverId: string, name: string, outside?: () => boolean): void => mockClient.getToolRouter()
    .registerExternalTools(serverId, name, [read], async () => { reached.push(serverId); return reply('ran'); }, undefined, outside);

const mcpCallHandler = mcpMetaTools.find((t) => t.tool.name === 'mcp_call')!.handler;
const judge = (name: string, args: Record<string, unknown> = {}) => mcpToolRuntime.resolveCallServer!('3', name, args);
/** 하나로 정했거나 맞는 서버가 없는 답 — 여럿에 맞으면 도구 루프는 여기까지 오지 않는다 */
const one = (server: Awaited<ReturnType<typeof judge>>): ToolCallServer | null => {
    if (server && 'ambiguous' in server) throw new Error(`여럿에 맞는다: ${server.ambiguous.join(', ')}`);
    return server;
};
const targetOf = async (name: string, args: Record<string, unknown> = {}): Promise<ToolCallTarget> => {
    const server = one(await judge(name, args))!;
    return { serverId: server.serverId, toolName: server.toolName };
};
const execute = (name: string, target?: ToolCallTarget, args: Record<string, unknown> = {}) =>
    mcpToolRuntime.executeTool(name, args, USER as never, { nameResolved: true, ...(target ? { target } : {}) });

beforeEach(async () => {
    await pool.closeAll();
    reached.length = 0;
    rows.length = 0;
    __resetCircuitsForTest();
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
        ['내 서버를 지우고 같은 이름으로 다시 설치', () => addMine('mcp-a', 'files'), async () => { await removeMine('mcp-a'); addMine('mcp-b', 'files'); }],
        ['내 서버가 사라지고 같은 이름의 전역 서버만 남음', () => addMine('mcp-a', 'files'), async () => { await removeMine('mcp-a'); addShared('srv-g', 'files'); }],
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
        await pool.remove('3', 'mcp-a', pool.get('3', 'mcp-a')!);
        ensureUserServers.mockImplementation(async () => addMine('mcp-a', 'files'));
        expect(textOf(await execute('files::read', target))).toBe('ran');
        expect(reached).toEqual(['mcp-a']);
    });

    it('mcp_call 은 판정할 때 정한 안쪽 이름을 쓴다 — 실행할 때 다시 풀지 않는다', async () => {
        addMine('mcp-ext', 'ext-files');
        const router = mockClient.getToolRouter();
        const args = { server: 'EXT-files', tool: 'read', args: {} };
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
        addMine('mcp-a', 'files', { answer: () => lost() });
        ensureUserServers.mockImplementation(async () => addMine('mcp-b', 'files'));
        expect((await execute('files::read')).isError).toBe(true);
        expect(reached).toEqual(['mcp-a']);
    });

    it('경로 인자를 어느 서버 기준으로 볼지 정한 뒤 다른 서버로 바뀌면 부르지 않는다', async () => {
        const outside = (): boolean => true;
        addMine('mcp-a', 'files', { outside: () => { void pool.remove('3', 'mcp-a', pool.get('3', 'mcp-a')!); addMine('mcp-b', 'files', { outside }); return true; } });
        const r = await execute('files::read', undefined, { path: 'a.txt' });
        expect(r.isError).toBe(true);
        expect(reached).toEqual([]);
        expect(textOf(await execute('files::read', undefined, { path: 'a.txt' }))).toBe('ran');
        expect(reached).toEqual(['mcp-b']);
    });
});

describe('풀에 없는 내 서버를 판정에서 정한다', () => {
    const outside = (): boolean => true;
    const inner = { server: 'files', tool: 'read', args: {} };
    const FORMS: Array<[string, string, Record<string, unknown>]> = [
        ['직접 호출', 'files::read', {}],
        ['경로 인자가 있는 직접 호출', 'files::read', { path: 'a.txt' }],
        ['mcp_call', 'mcp_call', inner],
    ];
    const CASES = FORMS.flatMap((f) => [true, false].map((shared) => [`${f[0]}${shared ? ', 같은 이름의 전역 서버도 있다' : ''}`, f[1], f[2], shared] as const));
    /** 도구 루프가 부르는 길 그대로 — 묻기 전에 정한 서버를 실행에 넘긴다 */
    const approve = async (name: string, args: Record<string, unknown>) => {
        const server = one(await judge(name, args));
        return { server, run: () => mcpToolRuntime.executeTool(name, args, USER as never, resolvedCallOptions(undefined, approvedDestinationOf(mcpToolRuntime, name, args, server))) };
    };
    const spawns = (...ids: string[]) => ensureUserServers.mockImplementation(async () => { for (const id of ids) if (rows.some((r) => r.id === id) && !pool.has('3', id)) addMine(id, 'files', { outside }); });

    it.each(CASES)('%s — 저장된 서버의 id 로 답하고, 실행이 그 서버를 띄워 부른다', async (_label, name, args, shared) => {
        saveMine('mcp-a', 'files');
        if (shared) addShared('srv-g', 'files', outside);
        spawns('mcp-a');
        const { server, run } = await approve(name, args);
        expect(server).toEqual({ serverId: 'mcp-a', serverName: 'files', toolName: 'files::read', mustAsk: true });
        expect(ensureUserServers).not.toHaveBeenCalled(); // 묻기 전에 띄우지 않는다
        expect(textOf(await run())).toBe('ran');
        expect(reached).toEqual(['mcp-a']);
    });

    it.each(CASES)('%s — 승인을 기다리는 사이 같은 이름의 다른 서버로 바뀌면 부르지 않는다', async (_label, name, args, shared) => {
        saveMine('mcp-a', 'files');
        if (shared) addShared('srv-g', 'files', outside);
        const { run } = await approve(name, args);
        await removeMine('mcp-a');
        saveMine('mcp-b', 'files');
        spawns('mcp-b');
        expect((await run()).isError).toBe(true);
        expect(reached).toEqual([]);
        // 다시 물으면 새 서버로 간다
        const again = await approve(name, args);
        expect(again.server?.serverId).toBe('mcp-b');
        expect(textOf(await again.run())).toBe('ran');
        expect(reached).toEqual(['mcp-b']);
    });

    it.each(CASES)('%s — 승인을 기다리는 사이 내 서버가 없어지거나 이어지지 않으면 전역 서버로 넘어가지 않는다', async (_label, name, args, shared) => {
        saveMine('mcp-a', 'files');
        if (shared) addShared('srv-g', 'files', outside);
        const { run } = await approve(name, args);
        expect(textOf(await run())).not.toBe('ran'); // 띄웠지만 이어지지 않았다
        await removeMine('mcp-a');
        expect(textOf(await run())).not.toBe('ran');
        expect(reached).toEqual([]);
    });

    it('전역 서버로 정한 호출은 그대로 전역으로 간다 — 내 서버를 띄우지 않는다', async () => {
        addShared('srv-g', 'files', outside);
        for (const [, name, args] of FORMS) {
            const { server, run } = await approve(name, args);
            expect(server?.serverId).toBe('srv-g');
            expect(textOf(await run())).toBe('ran');
        }
        expect(reached).toEqual(['srv-g', 'srv-g', 'srv-g']);
        expect(ensureUserServers).not.toHaveBeenCalled();
    });
});

describe('승인 때 서버를 정하지 못한 호출(bindServer)', () => {
    // 경로 인자가 있는 호출까지 보려고 서버는 모두 컨테이너에서 도는 것으로 둔다
    const outside = (): boolean => true;
    const inner = { server: 'files', tool: 'read', args: {} };
    /** 승인을 거친 호출 — 판정에서 정한 서버가 없으니 부를 때 하나로 정한다. 도구 루프가 부르는 길 그대로 */
    const approved = (name: string, args: Record<string, unknown> = {}) =>
        mcpToolRuntime.executeTool(name, args, USER as never, resolvedCallOptions(undefined, approvedDestinationOf(mcpToolRuntime, name, args, null)));
    const CALLS: Array<[string, () => Promise<MCPToolResult>]> = [
        ['직접 호출', () => approved('files::read')],
        ['경로 인자가 있는 직접 호출', () => approved('files::read', { path: 'a.txt' })],
        ['mcp_call', () => approved('mcp_call', inner)],
    ];
    const start = (id: string, over?: Parameters<typeof addMine>[2]) => { ensureUserServers.mockImplementation(async () => { if (!pool.has('3', id)) addMine(id, 'files', { outside, ...over }); }); };

    it.each(CALLS)('%s — 쉬던 내 서버를 띄워 그 서버로 보낸다', async (_label, call) => {
        saveMine('mcp-a', 'files');
        start('mcp-a');
        expect(textOf(await call())).toBe('ran');
        expect(reached).toEqual(['mcp-a']);
    });

    it.each(CALLS)('%s — 같은 이름의 전역 서버가 있어도 쉬던 내 서버로 보낸다', async (_label, call) => {
        saveMine('mcp-a', 'files');
        addShared('srv-g', 'files', outside);
        start('mcp-a');
        expect(textOf(await call())).toBe('ran');
        expect(reached).toEqual(['mcp-a']);
    });

    it.each(CALLS)('%s — 내 서버가 이어지지 않으면 같은 이름의 전역 서버로 넘어가지 않고 다시 부르라고 답한다', async (label, call) => {
        saveMine('mcp-a', 'files');
        addShared('srv-g', 'files', outside);
        const r = await call();
        expect(r.isError).toBe(true);
        // 도는 곳을 모르는 경로 인자는 사용자 폴더 기준으로 먼저 검사한다
        if (!label.startsWith('경로')) expect(textOf(r)).toContain('서버가 연결되지 않아');
        expect(reached).toEqual([]);
    });

    it.each(CALLS)('%s — 다시 이은 서버가 다른 서버면 보내지 않는다', async (_label, call) => {
        saveMine('mcp-a', 'files');
        start('mcp-a', { answer: () => { ensureUserServers.mockImplementation(async () => addMine('mcp-b', 'files', { outside })); return lost(); } });
        const r = await call();
        expect(r.isError).toBe(true);
        expect(reached).toEqual(['mcp-a']);
    });

    it('다시 이은 서버가 다르면 서버가 바뀌었다고 답하고, 같은 서버면 한 번 더 부른다', async () => {
        saveMine('mcp-a', 'files');
        start('mcp-a', { answer: () => { start('mcp-b'); return lost(); } });
        expect(textOf(await approved('files::read'))).toContain('서버 연결이 바뀌어');
        await pool.closeAll();
        reached.length = 0;
        start('mcp-a', { answer: () => (reached.length === 1 ? lost() : reply('ran')) });
        expect(textOf(await approved('files::read'))).toBe('ran');
        expect(reached).toEqual(['mcp-a', 'mcp-a']);
    });

    it.each(CALLS)('%s — 내 서버가 없으면 그 사이 생긴 전역 서버로 보내지 않고 서버를 찾을 수 없다고 끝낸다', async (label, call) => {
        addShared('srv-g', 'files', outside);
        const r = await call();
        expect(r.isError).toBe(true);
        // 도는 곳을 모르는 경로 인자는 사용자 폴더 기준으로 먼저 검사한다
        if (!label.startsWith('경로')) expect(textOf(r)).toContain("서버를 찾을 수 없어 도구를 실행하지 않았습니다: 'files'");
        expect(reached).toEqual([]);
        // 다시 부르면 그 전역 서버로 다시 묻고, 그 서버로 간다
        const { server, r: again } = await judged(inner);
        expect(server).toMatchObject({ serverId: 'srv-g' });
        expect(textOf(again)).toBe('ran');
        expect(reached).toEqual(['srv-g']);
    });

    it('경로 인자를 볼 서버를 정할 때도 전역 서버로 묶지 않는다', async () => {
        addShared('srv-g', 'files', outside);
        const router = mockClient.getToolRouter();
        expect(await router.destinationOf('files::read', { path: 'a.txt' }, USER as never, undefined, { bindServer: true })).toBeUndefined();
        expect(await router.destinationOf('files::read', { path: 'a.txt' }, USER as never)).toMatchObject({ serverId: 'srv-g' });
    });

    const addSharedExport = (id: string, name: string): void => mockClient.getToolRouter()
        .registerExternalTools(id, name, [{ ...read, name: 'export' }], async () => { reached.push(id); return reply('ran'); }, undefined, outside);
    const wanted = (server: string) => ({ server, tool: 'export', args: {} });
    const MISSING: Array<[string, () => Promise<MCPToolResult>]> = [
        ['직접 호출', () => approved('files::export')],
        ['mcp_call', () => approved('mcp_call', wanted('files'))],
    ];

    it.each(MISSING)('%s — 이어진 내 서버에 그 도구가 없으면 전역 서버의 같은 이름 도구를 부르지 않고 없는 도구로 끝낸다', async (_label, call) => {
        addMine('mcp-a', 'files');
        addSharedExport('srv-g', 'files');
        expect(await judge('mcp_call', wanted('files'))).toMatchObject({ serverId: 'mcp-a', toolName: 'files::export' });
        const r = await call();
        expect(r.isError).toBe(true);
        expect(textOf(r)).toMatch(/찾을 수 없|없습니다/);
        expect(reached).toEqual([]);
    });

    it('mcp_call — 내 서버에 없는 도구를 별칭으로 이어지는 다른 이름의 전역 서버에서 부르지 않는다', async () => {
        addMine('mcp-a', 'files');
        addSharedExport('srv-ext', 'ext-files');
        expect((await approved('mcp_call', wanted('files'))).isError).toBe(true);
        expect(reached).toEqual([]);
    });

    /** 도구 루프가 부르는 길 그대로 — 판정한 서버가 있으면 그것을, 없으면 "부를 때 하나로 정한다"는 표식을 넘긴다 */
    const judged = async (args: Record<string, unknown>) => {
        const server = one(await judge('mcp_call', args));
        const r = await mcpToolRuntime.executeTool('mcp_call', args, USER as never, resolvedCallOptions(undefined, approvedDestinationOf(mcpToolRuntime, 'mcp_call', args, server)));
        return { server, r };
    };
    const OTHERS: Array<[string, () => void, string | null]> = [
        ['내 files 와 내 ext-files', () => { addMine('mcp-a', 'files'); addMine('mcp-ext', 'ext-files', { tools: ['export'] }); }, 'mcp-a'],
        ['내 files 와 전역 ext-files', () => { addMine('mcp-a', 'files'); addSharedExport('srv-ext', 'ext-files'); }, 'mcp-a'],
        ['전역 files 와 내 ext-files', () => { addShared('srv-g', 'files', outside); addMine('mcp-ext', 'ext-files', { tools: ['export'] }); }, null],
        ['전역 files 와 전역 ext-files', () => { addShared('srv-g', 'files', outside); addSharedExport('srv-ext', 'ext-files'); }, null],
    ];

    it.each(OTHERS)('mcp_call — 댄 서버에 없는 도구를 다른 이름의 서버에서 찾지 않는다: %s', async (_label, add, shown) => {
        add();
        const { server, r } = await judged(wanted('files'));
        expect(server?.serverId ?? null).toBe(shown);
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain("'files' 서버에서 'export' 도구를 찾을 수 없습니다");
        expect(reached).toEqual([]);
        // 그 도구가 있는 서버를 대면 카드에 보인 서버와 도는 서버가 같다
        const right = await judged(wanted('ext-files'));
        expect(textOf(right.r)).toBe('ran');
        expect(right.server).toMatchObject({ serverName: 'ext-files', toolName: 'ext-files::export' });
        expect(reached).toEqual([right.server!.serverId]);
    });

    it.each(MISSING)('%s — 꺼 뒀지만 아직 떠 있는 내 서버도 내 서버로 본다', async (_label, call) => {
        saveMine('mcp-a', 'files', { enabled: false });
        addMine('mcp-a', 'files');
        addSharedExport('srv-g', 'files');
        expect(await judge('mcp_call', wanted('files'))).toMatchObject({ serverId: 'mcp-a', toolName: 'files::export' });
        expect((await call()).isError).toBe(true);
        expect(reached).toEqual([]);
    });

    it.each(MISSING)('%s — 내 서버에 없는 도구이고 저장된 목록도 읽지 못하면 부르지 않는다', async (_label, call) => {
        addMine('mcp-a', 'files');
        addSharedExport('srv-g', 'files');
        listUserServers.mockRejectedValue(new Error('db down'));
        const r = await call();
        listUserServers.mockReset().mockImplementation(async (userId) => rows.filter((x) => x.user_id === userId));
        expect(r.isError).toBe(true);
        expect(reached).toEqual([]);
    });

    /** 둘 다 내 것이고 도구 이름도 같다 — `mcp-` 를 빼면 이름이 같아진다 */
    const TWO: Array<[string, string]> = [['mcp-1', 'files'], ['mcp-2', 'mcp-files']];
    const ORDERS = [['files 를 먼저 설치', TWO], ['mcp-files 를 먼저 설치', [...TWO].reverse()]] as const;
    const LIVE: Array<[string, string[]]> = [['둘 다 풀에 없다', []], ['files 만 떠 있다', ['files']], ['mcp-files 만 떠 있다', ['mcp-files']], ['둘 다 떠 있다', ['files', 'mcp-files']]];
    const CASES = ORDERS.flatMap(([order, servers]) => LIVE.map(([label, live]) => [`${label}, ${order}`, servers, live] as const));

    it.each(CASES)('mcp_call — 글자 그대로 같은 이름의 서버로 간다: %s', async (_label, servers, live) => {
        for (const [id, name] of servers) saveMine(id, name);
        for (const [id, name] of servers) if (live.includes(name)) addMine(id, name);
        ensureUserServers.mockImplementation(async () => { for (const [id, name] of servers) if (!pool.has('3', id)) addMine(id, name); });
        for (const [id, name] of TWO) {
            const { server, r } = await judged({ server: name, tool: 'read', args: {} });
            expect(server?.serverId).toBe(id);
            expect(textOf(r)).toBe('ran');
            expect(reached.splice(0)).toEqual([id]);
        }
    });

    it.each(CASES)('mcp_call — 그대로 같은 이름이 없고 둘 이상에 맞으면 고르지 않는다: %s', async (_label, servers, live) => {
        for (const [id, name] of servers) saveMine(id, name);
        for (const [id, name] of servers) if (live.includes(name)) addMine(id, name);
        const args = { server: 'mcp_files', tool: 'read', args: {} };
        const server = await judge('mcp_call', args);
        expect(server).toEqual({ ambiguous: expect.arrayContaining(['files', 'mcp-files']) });
        // 정하지 못한 채로 불려도(승인 뒤 여럿이 된 경우) 고르지 않는다
        const r = await approved('mcp_call', args);
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('서버 이름이 여럿에 맞습니다');
        expect(reached).toEqual([]);
        expect(ensureUserServers).not.toHaveBeenCalled();
    });

    /** 이름이 둘에 맞는 구성 — 지적된 `files` → mcp-files·mcp_files. 저장만 된 것, 떠 있는 것, 전역이 섞인 것 */
    const AMBIGUOUS: Array<[string, () => void]> = [
        ['둘 다 풀에 없다', () => { saveMine('mcp-1', 'mcp-files'); saveMine('mcp-2', 'mcp_files'); }],
        ['둘 다 떠 있다', () => { addMine('mcp-1', 'mcp-files'); addMine('mcp-2', 'mcp_files'); }],
        ['하나는 전역이다', () => { addMine('mcp-1', 'mcp-files'); addShared('srv-g', 'mcp_files', outside); }],
    ];
    const AS: Array<[string, string, Record<string, unknown>]> = [
        ['mcp_call', 'mcp_call', inner], ['직접 호출', 'files::read', {}], ['별칭', 'mcp__files__read', {}],
    ];

    it.each(AMBIGUOUS.flatMap(([label, add]) => AS.map(([as, name, args]) => [`${as}, ${label}`, add, name, args] as const)))(
        '이름이 두 서버에 맞으면 "정하지 못함"이 아니라 그 서버들의 정확한 이름으로 답한다: %s', async (_label, add, name, args) => {
            add();
            const answer = await judge(await mcpToolRuntime.resolveCallName!('3', name, { startServers: false }), args);
            expect(answer).toEqual({ ambiguous: expect.arrayContaining(['mcp-files', 'mcp_files']) });
            expect(ensureUserServers).not.toHaveBeenCalled();
            // 정확한 이름을 대면 그 서버로 정해진다
            expect(await judge('mcp_call', { ...inner, server: 'mcp-files' })).toMatchObject({ serverId: 'mcp-1' });
            expect(await judge('mcp-files::read')).toMatchObject({ serverId: 'mcp-1' });
            // 댄 이름과 그대로 같은 서버가 생기면 그것으로 정해진다
            saveMine('mcp-3', 'files');
            expect(await judge('mcp_call', inner)).toMatchObject({ serverId: 'mcp-3' });
        });

    it.each(CASES)('mcp_call — 대소문자만 다른 이름이 접두를 뺀 이름보다 먼저다: %s', async (_label, servers, live) => {
        for (const [id, name] of servers) saveMine(id, name);
        for (const [id, name] of servers) if (live.includes(name)) addMine(id, name);
        ensureUserServers.mockImplementation(async () => { for (const [id, name] of servers) if (!pool.has('3', id)) addMine(id, name); });
        for (const [id, name] of TWO) {
            expect(textOf((await judged({ server: name.toUpperCase(), tool: 'read', args: {} })).r)).toBe('ran');
            expect(reached.splice(0)).toEqual([id]);
        }
    });

    it('별칭으로만 여러 서버에 맞는 이름도 그 서버들의 이름으로 답한다', async () => {
        addMine('mcp-1', 'a-files');
        addMine('mcp-2', 'b-files');
        for (const name of ['files::read', 'mcp__files__read']) {
            expect(await mcpToolRuntime.resolveCallName!('3', name, { startServers: false })).toBe(name);
            expect(await judge(name)).toEqual({ ambiguous: ['a-files', 'b-files'] });
        }
    });

    it('mcp_call — 대소문자만 다른 이름이 둘이면 고르지 않는다', async () => {
        addMine('mcp-1', 'files');
        addShared('srv-g', 'Files', outside);
        expect(await judge('mcp_call', { server: 'FILES', tool: 'read', args: {} })).toEqual({ ambiguous: ['files', 'Files'] });
        expect(textOf((await judged({ server: 'Files', tool: 'read', args: {} })).r)).toBe('ran');
        expect(reached).toEqual(['srv-g']);
    });

    it('mcp_call — 내 mcp-files 와 전역 files 도 댄 이름 그대로 간다', async () => {
        addMine('mcp-2', 'mcp-files');
        addShared('srv-g', 'files', outside);
        expect(await judge('mcp_call', { server: 'files', tool: 'read' })).toMatchObject({ serverId: 'srv-g', serverName: 'files' });
        expect(await judge('mcp_call', { server: 'mcp-files', tool: 'read' })).toMatchObject({ serverId: 'mcp-2', serverName: 'mcp-files' });
        const listed = await mcpToolRuntime.executeTool('mcp_list_tools', {}, USER as never);
        expect(textOf(listed)).toContain('mcp-files, files');
    });

    it('mcp_call — 맞는 이름이 하나면 접두가 달라도 그 서버로 간다', async () => {
        addMine('mcp-2', 'mcp-files');
        const { server, r } = await judged({ server: 'files', tool: 'read', args: {} });
        expect(server).toMatchObject({ serverId: 'mcp-2', serverName: 'mcp-files' });
        expect(textOf(r)).toBe('ran');
    });

    it('저장된 서버 목록을 읽지 못하면 부르지 않는다', async () => {
        addShared('srv-g', 'files', outside);
        listUserServers.mockRejectedValue(new Error('db down'));
        for (const [, call] of CALLS) expect((await call()).isError).toBe(true);
        listUserServers.mockReset().mockImplementation(async (userId) => rows.filter((r) => r.user_id === userId));
        expect(reached).toEqual([]);
    });

    it('컨테이너에서 도는 서버를 띄웠으면 경로 인자를 바꾸지 않고 그 서버로 보낸다', async () => {
        const seen: unknown[] = [];
        saveMine('mcp-a', 'files');
        ensureUserServers.mockImplementation(async () => {
            if (pool.has('3', 'mcp-a')) return;
            addMine('mcp-a', 'files', { outside: () => true });
            (pool.get('3', 'mcp-a') as unknown as { callTool: (n: string, a: unknown) => Promise<MCPToolResult> }).callTool = async (_n, a) => { seen.push(a); return reply('ran'); };
        });
        expect(textOf(await approved('files::read', { path: '/data/a.txt' }))).toBe('ran');
        expect(seen).toEqual([{ path: '/data/a.txt' }]);
    });
});

describe('승인이 필요 없는 호출', () => {
    it('mcp_call 은 서버를 미리 묶지 않는다 — 이름을 푼 뒤 같은 이름의 서버로 바뀌면 지금 이어진 서버로 간다', async () => {
        addMine('mcp-a', 'files');
        const router = mockClient.getToolRouter();
        const bound = router.boundCall.bind(router);
        jest.spyOn(router, 'boundCall').mockImplementation((...call) => {
            const wired = bound(...call);
            if (call[0] !== 'files::read') return wired; // 바깥 mcp_call
            return { ...wired, exec: async (...run) => {
                await removeMine('mcp-a');
                addMine('mcp-b', 'files');
                return wired.exec(...run);
            } };
        });
        expect(textOf(await execute('mcp_call', undefined, { server: 'files', tool: 'read', args: {} }))).toBe('ran');
        expect(reached).toEqual(['mcp-b']);
    });

    it('내 서버에 없는 도구를 mcp_call 로 부르면 같은 이름의 전역 서버로 간다 — 직접 호출과 같다', async () => {
        for (const [name, args] of [['files::export', {}], ['mcp_call', { server: 'files', tool: 'export', args: {} }]] as const) {
            addMine('mcp-a', 'files');
            mockClient.getToolRouter().registerExternalTools('srv-g', 'files', [{ ...read, name: 'export' }], async () => { reached.push('srv-g'); return reply('ran'); });
            expect(textOf(await execute(name, undefined, args))).toBe('ran');
        }
        expect(reached).toEqual(['srv-g', 'srv-g']);
    });

    it('끊긴 내 서버와 같은 이름의 전역 서버가 있으면 전역 서버로 간다 — 저장된 목록을 보지 않는다', async () => {
        listUserServers.mockClear();
        for (const [name, args] of [['files::read', {}], ['mcp_call', { server: 'files', tool: 'read', args: {} }]] as const) {
            saveMine('mcp-a', 'files');
            addShared('srv-g', 'files');
            expect(textOf(await execute(name, undefined, args))).toBe('ran');
        }
        expect(reached).toEqual(['srv-g', 'srv-g']);
        expect(listUserServers).not.toHaveBeenCalled();
        expect(ensureUserServers).not.toHaveBeenCalled();
    });

    it('풀에 없는 서버를 mcp_call 로 부르면 띄우지 않고 찾을 수 없다고 답한다', async () => {
        saveMine('mcp-a', 'files');
        expect(textOf(await execute('mcp_call', undefined, { server: 'files', tool: 'read', args: {} }))).toContain('찾을 수 없습니다');
        expect(ensureUserServers).not.toHaveBeenCalled();
    });
});
