/**
 * 도구 호출이 갈 외부 서버(ToolRuntime.resolveCallServer) — 채팅 승인의 "이 대화에서 이 서버 계속 허용" 이 이 id 로 묶는다(2026-12-21).
 * 실행과 다른 서버를 가리키면 허용하지 않은 서버가 묻지 않고 실행되므로, 실제 라우터로 실행까지 해 보고 같은 서버인지 맞춘다.
 */
import { UserMCPPool } from '../user-pool';
import type { ExternalMCPClient } from '../external-client';
import { ToolRouter } from '../tool-router';

const pool = new UserMCPPool();
let router: ToolRouter;
const ensureUserServers = jest.fn(async () => undefined);
/** 저장된 서버 목록(mcp_servers) — 풀에 떠 있는지와 상관없다 */
const rows: Array<{ id: string; user_id: string | null; name: string; enabled: boolean }> = [];
const listUserServers = jest.fn(async (userId: string) => rows.filter((r) => r.user_id === userId || r.user_id === null));
jest.mock('../../../runtime-ports/db-access', () => ({ ...jest.requireActual('../../../runtime-ports/db-access'), getPool: () => ({}) }));
jest.mock('../data/mcp-catalog-repository', () => ({ ...jest.requireActual('../data/mcp-catalog-repository'), McpCatalogRepository: jest.fn(() => ({ listUserServers })) }));
jest.mock('../user-pool', () => ({ ...jest.requireActual('../user-pool'), getUserMCPPool: () => pool }));
jest.mock('../lifecycle-supervisor', () => ({ getLifecycleSupervisor: () => ({ ensureUserServers }) }));
jest.mock('../unified-client', () => ({ getUnifiedMCPClient: () => ({ getToolRouter: () => router }) }));

import type { ToolCallServer } from '../../../runtime-ports/tool-runtime';
import { callServerOf } from '../../../tool-contract/canonical-tool-name';
import { mcpToolRuntime } from '../runtime';
import { mcpMetaTools } from '../mcp-meta-tools';

const USER = { userId: '3', role: 'user' as const };
const tool = (name: string) => ({ name, description: '', inputSchema: { type: 'object' as const, properties: {} } });
/** 호출이 닿은 서버 id — 실행기가 적는다 */
const reached: string[] = [];

/** 저장된 내 서버 — 이미 있으면 그대로 둔다 */
function saveMine(id: string, name: string, over: { userId?: string; enabled?: boolean } = {}): void {
    if (!rows.some((r) => r.id === id)) rows.push({ id, user_id: over.userId ?? '3', name, enabled: over.enabled ?? true });
}
function addMine(serverId: string, name: string, tools: string[], status = 'connected', userId = '3'): void {
    saveMine(serverId, name, { userId });
    pool.add(userId, serverId, {
        getStatus: () => ({ serverId, serverName: name, status, toolCount: tools.length }),
        getTools: () => tools.map(tool),
        getConfig: () => ({ id: serverId, name, transport_type: 'stdio' }),
        callTool: async () => { reached.push(serverId); return { content: [{ type: 'text', text: 'ok' }] }; },
        disconnect: async () => undefined,
    } as unknown as ExternalMCPClient);
}
function addShared(serverId: string, name: string, tools: string[]): void {
    router.registerExternalTools(serverId, name, tools.map(tool), async () => { reached.push(serverId); return { content: [{ type: 'text', text: 'ok' }] }; });
}
const resolve = (name: string, args: Record<string, unknown> = {}) => mcpToolRuntime.resolveCallServer!('3', name, args) as Promise<ToolCallServer | null>;
const mcpCall = mcpMetaTools.find((d) => d.tool.name === 'mcp_call')!;

beforeEach(async () => {
    await pool.closeAll();
    router = new ToolRouter({ userPool: pool });
    reached.length = 0;
    rows.length = 0;
    listUserServers.mockClear();
});

describe('resolveCallServer', () => {
    it('직접 이름 · 별칭 · mcp_call 이 모두 같은 서버로 모이고, 실제 실행도 그 서버로 간다', async () => {
        addMine('mcp-a1', 'gws-calendar', ['create_event']);
        addShared('srv-g', 'everything', ['echo']);
        const expected = { serverId: 'mcp-a1', serverName: 'gws-calendar', toolName: 'gws-calendar::create_event' };
        expect(await resolve('gws-calendar::create_event')).toEqual(expected);
        // 별칭은 도구 루프가 이름부터 푼다(resolveCallName) — 서버를 찾는 자리는 푼 이름만 받는다
        expect(await resolve(await mcpToolRuntime.resolveCallName!('3', 'mcp__calendar__create_event'))).toEqual(expected);
        expect(await resolve('mcp__calendar__create_event')).toBeNull();
        expect(await resolve('mcp_call', { server: 'GWS-Calendar', tool: 'create_event' })).toEqual(expected);
        expect(await resolve('mcp_call', { server: 'everything', tool: 'echo' })).toMatchObject({ serverId: 'srv-g' });

        await router.executeTool(expected.toolName, {}, USER);
        await mcpCall.handler({ server: 'gws-calendar', tool: 'create_event', arguments: {} }, USER);
        await mcpCall.handler({ server: 'everything', tool: 'echo', arguments: {} }, USER);
        expect(reached).toEqual(['mcp-a1', 'mcp-a1', 'srv-g']);
    });

    it('같은 이름이면 내 서버가 전역보다 먼저다 — 내 서버에 없는 도구를 전역 서버의 것으로 답하지 않는다', async () => {
        addMine('mcp-mine', 'crm', ['search']);
        addShared('srv-g', 'crm', ['search', 'export']);
        expect((await resolve('crm::search'))?.serverId).toBe('mcp-mine');
        expect(await resolve('crm::export')).toMatchObject({ serverId: 'mcp-mine' });
        // 승인을 거치지 않는 호출은 이름대로 간다
        await router.executeTool('crm::search', {}, USER);
        await router.executeTool('crm::export', {}, USER);
        expect(reached).toEqual(['mcp-mine', 'srv-g']);
    });

    it('내 서버가 끊겨 있어도 같은 이름의 전역 서버가 아니라 내 서버로 정한다', async () => {
        addMine('mcp-mine', 'crm', ['search'], 'disconnected');
        expect((await resolve('crm::search'))?.serverId).toBe('mcp-mine'); // 전역에 없으면 되살려 그 서버로 간다
        addShared('srv-g', 'crm', ['search']);
        expect((await resolve('crm::search'))?.serverId).toBe('mcp-mine');
        // 승인을 거치지 않는 호출은 이름대로 간다
        await router.executeTool('crm::search', {}, USER);
        expect(reached).toEqual(['srv-g']);
    });

    it('이름이 같은 전역 서버가 있어도 풀에 없는 내 서버로 정한다 — 꺼 둔 내 서버·남의 서버는 세지 않는다', async () => {
        addShared('srv-g', 'crm', ['search']);
        const calls = [['crm::search', {}], ['mcp_call', { server: 'CRM', tool: 'search' }]] as const;
        saveMine('mcp-off', 'crm', { enabled: false });
        saveMine('mcp-other', 'crm', { userId: '4' });
        for (const [name, args] of calls) expect(await resolve(name, args)).toMatchObject({ serverId: 'srv-g' });
        saveMine('mcp-mine', 'crm');
        for (const [name, args] of calls) expect(await resolve(name, args)).toEqual({ serverId: 'mcp-mine', serverName: 'crm', toolName: 'crm::search', mustAsk: true });
    });

    it('떠 있는 내 서버로 정해지거나 외부 호출이 아니면 저장된 목록을 읽지 않는다', async () => {
        addMine('mcp-a1', 'files', ['read']);
        await resolve('files::read');
        await resolve('web_search');
        expect(listUserServers).not.toHaveBeenCalled();
    });

    it('전역 서버에 없는 도구는 정하지 않는다 — 꺼져 있던 같은 이름의 내 서버가 되살아나 받을 수 있다', async () => {
        addShared('srv-g', 'crm', ['search']);
        expect(await resolve('crm::delete_all')).toBeNull();
        ensureUserServers.mockImplementationOnce(async () => { addMine('mcp-mine', 'crm', ['delete_all']); return undefined; });
        await router.executeTool('crm::delete_all', {}, USER);
        expect(reached).toEqual(['mcp-mine']);
    });

    it('내 서버에 없는 도구 이름은 그 서버로 본다', async () => {
        addMine('mcp-a1', 'crm', ['search']);
        expect(await resolve('mcp_call', { server: 'crm', tool: 'serch' })).toEqual({ serverId: 'mcp-a1', serverName: 'crm', toolName: 'crm::serch' });
    });

    it('내장 도구 · 모르는 서버 · 빈 인자 · 남의 서버는 null', async () => {
        addMine('mcp-other', 'crm', ['search'], 'connected', '4');
        expect(await resolve('web_search', { query: 'x' })).toBeNull();
        expect(await resolve('crm::search')).toBeNull();
        expect(await resolve('mcp_call', { server: 'crm', tool: 'search' })).toBeNull();
        expect(await resolve('mcp_call', { server: 'crm' })).toBeNull();
        expect(await resolve('mcp_list_tools', {})).toBeNull();
    });
});

describe('callServerOf — 없음과 읽지 못함', () => {
    const judge = (name: string, args: Record<string, unknown> = {}) => callServerOf(mcpToolRuntime, '3', name, args);
    const viaCall = { server: 'crm', tool: 'search' };

    it('저장된 목록을 읽지 못하면 없음(null)이 아니라 읽지 못함이다 — 같은 이름의 전역 서버로도 답하지 않는다', async () => {
        saveMine('mcp-a1', 'crm');
        for (const shared of [false, true]) {
            if (shared) addShared('g1', 'crm', ['search']);
            listUserServers.mockRejectedValue(new Error('db down'));
            expect(await judge('crm::search')).toEqual({ reason: 'server_unread' });
            expect(await judge('mcp_call', viaCall)).toEqual({ reason: 'server_unread' });
            listUserServers.mockImplementation(async (userId) => rows.filter((r) => r.user_id === userId || r.user_id === null));
            expect(await judge('crm::search')).toMatchObject({ serverId: 'mcp-a1' });
        }
        expect(await judge('nowhere::search')).toBeNull();
    });

    it('이름이 여러 서버에 맞으면 그 서버들의 정확한 이름을 담아 고를 수 없다고 답한다', async () => {
        saveMine('mcp-a1', 'mcp-crm');
        saveMine('mcp-a2', 'mcp_crm');
        expect(await judge('mcp_call', viaCall)).toEqual({ reason: 'server_ambiguous', text: 'mcp-crm, mcp_crm' });
        expect(await judge('crm::search')).toEqual({ reason: 'server_ambiguous', text: 'mcp-crm, mcp_crm' });
    });

    it('목록이 필요 없는 호출은 읽지 못해도 정한다 — 떠 있는 내 서버와 내장 도구', async () => {
        addMine('mcp-a1', 'crm', ['search']);
        listUserServers.mockRejectedValue(new Error('db down'));
        expect(await judge('crm::search')).toMatchObject({ serverId: 'mcp-a1' });
        expect(await judge('mcp_call', viaCall)).toMatchObject({ serverId: 'mcp-a1' });
        expect(await judge('web_search')).toBeNull();
        listUserServers.mockImplementation(async (userId) => rows.filter((r) => r.user_id === userId || r.user_id === null));
    });
});

describe('resolveCallName — 승인 판정이 볼 실제 이름', () => {
    it('별칭은 실행될 이름으로 풀고, 내장 도구·이미 실제 이름·모르는 이름은 그대로 둔다', async () => {
        addMine('mcp-a1', 'gws-calendar', ['create_event']);
        const name = (n: string) => mcpToolRuntime.resolveCallName!('3', n);
        expect(await name('mcp__calendar__create_event')).toBe('gws-calendar::create_event');
        expect(await name('mcp__plugin_google_gws-calendar__create_event')).toBe('gws-calendar::create_event');
        expect(await name('gws-calendar::create_event')).toBe('gws-calendar::create_event');
        expect(await name('web_search')).toBe('web_search');
        expect(await name('mcp__nowhere__create_event')).toBe('mcp__nowhere__create_event');
    });
});

/** 바탕에서 서버를 정하지 못했거나 다른 서버로 정해 다시 물었던 호출 — 지금은 서버를 알아도 "계속 허용"으로 건너뛰지 않는다 */
describe('매번 물을 호출(mustAsk)', () => {
    const viaCall = (server: string, tool: string) => resolve('mcp_call', { server, tool });

    it('떠 있는 서버로 바로 정해지면 달지 않는다', async () => {
        addMine('mcp-a', 'crm', ['search']);
        addShared('srv-g', 'everything', ['echo']);
        for (const r of [await resolve('crm::search'), await viaCall('CRM', 'search'), await viaCall('crm', 'gone'), await resolve('everything::echo'), await viaCall('everything', 'echo')]) {
            expect(r).not.toBeNull();
            expect(r).not.toHaveProperty('mustAsk');
        }
    });

    it('풀에 없는 저장 서버 — 같은 이름의 전역 서버가 떠 있어도 같다', async () => {
        saveMine('mcp-a', 'crm');
        const both = async () => { for (const r of [await resolve('crm::search'), await viaCall('crm', 'search')]) expect(r).toMatchObject({ serverId: 'mcp-a', mustAsk: true }); };
        await both();
        addShared('srv-g', 'crm', ['search']);
        await both();
    });

    it('끊긴 내 서버와 같은 이름의 전역 서버가 함께 있다', async () => {
        addMine('mcp-a', 'crm', ['search'], 'disconnected');
        addShared('srv-g', 'crm', ['search']);
        expect(await resolve('crm::search')).toMatchObject({ serverId: 'mcp-a', mustAsk: true });
        expect(await viaCall('crm', 'search')).toMatchObject({ serverId: 'mcp-a', mustAsk: true });
    });

    it('mcp_call 의 이름이 먼저 떠 있는 다른 서버로도 읽힌다', async () => {
        addMine('mcp-a', 'mcp-files', ['read']);
        addMine('mcp-b', 'files', ['read']);
        expect(await viaCall('files', 'read')).toMatchObject({ serverId: 'mcp-b', mustAsk: true });
        expect(await viaCall('mcp-files', 'read')).toEqual({ serverId: 'mcp-a', serverName: 'mcp-files', toolName: 'mcp-files::read' });
    });

    it('mcp_call 이 댄 서버에 없는 도구가 별칭으로 다른 서버에 이어진다', async () => {
        addMine('mcp-a', 'files', ['read']);
        addMine('mcp-b', 'ext-files', ['write']);
        expect(await viaCall('files', 'write')).toMatchObject({ serverId: 'mcp-a', mustAsk: true });
    });
});
