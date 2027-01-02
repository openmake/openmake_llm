/**
 * 리소스·프롬프트 메타 도구가 갈 서버 — mcp_call 과 같이 승인 때 정한 서버(id)에만 간다.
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
const rows: Array<{ id: string; user_id: string; name: string; enabled: boolean }> = [];
const listUserServers = jest.fn(async () => rows);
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
import { __resetCircuitsForTest } from '../../../tool-contract/tool-health';
import { approvalServerOf, approvedDestinationOf, callServerOf, isServerRefusal, resolvedCallOptions } from '../../../tool-contract/canonical-tool-name';

const USER = { userId: '3', role: 'user' as const };
/** 요청이 닿은 서버 id */
const reached: string[] = [];

const save = (id: string, name: string): void => { if (!rows.some((r) => r.id === id)) rows.push({ id, user_id: '3', name, enabled: true }); };
function start(serverId: string, name: string, tools: string[] = ['read'], status = 'connected'): void {
    save(serverId, name);
    const answer = <T>(value: T) => async (): Promise<T> => { reached.push(serverId); return value; };
    pool.add('3', serverId, {
        getStatus: () => ({ serverId, serverName: name, status, toolCount: tools.length }),
        getTools: () => tools.map((tool) => ({ name: tool, description: '', inputSchema: { type: 'object', properties: {} } })),
        getConfig: () => ({ id: serverId, name, transport_type: 'stdio' }),
        getServerCapabilities: () => ({ resources: {}, prompts: {} }),
        getSdkClient: () => ({
            readResource: answer({ contents: [{ uri: 'note://a', text: '본문' }] }),
            getPrompt: answer({ messages: [] }),
            listPrompts: answer({ prompts: [] }),
            listResources: answer({ resources: [] }),
        }),
        disconnect: async () => undefined,
    } as unknown as ExternalMCPClient);
}

/** 도구 루프와 같은 차례 — 서버를 정하고(승인), 사이에 between 이 일어난 뒤 실행한다 */
async function approvedCall(name: string, args: Record<string, unknown>, between: () => void | Promise<void> = () => undefined, signal?: AbortSignal) {
    const server = await callServerOf(mcpToolRuntime, '3', name, args);
    if (isServerRefusal(server)) return { refused: server };
    const to = approvedDestinationOf(mcpToolRuntime, name, args, server);
    await between();
    const r = await mcpToolRuntime.executeTool(name, args, USER as never, resolvedCallOptions(signal, to));
    return { server, isError: r.isError === true, said: r.content.map((c) => ('text' in c ? c.text : '')).join('') };
}
const CALLS: Array<[string, Record<string, unknown>]> = [
    ['mcp_read_resource', { server: 'files', uri: 'note://a' }],
    ['mcp_get_prompt', { server: 'files', name: 'p' }],
    ['mcp_list_resources', { server: 'files' }],
];

beforeEach(async () => {
    await pool.closeAll();
    reached.length = 0;
    rows.length = 0;
    __resetCircuitsForTest();
    ensureUserServers.mockReset().mockResolvedValue(undefined);
    listUserServers.mockReset().mockImplementation(async () => rows);
    mockClient = new UnifiedMCPClient();
    contributeBuiltInTools('mcp-runtime', mcpMetaTools);
});
afterEach(() => resetBuiltInToolContributions());

describe.each(CALLS)('%s', (name, args) => {
    it('승인한 뒤 이름이 더 잘 맞는 서버가 떠도 승인한 서버로만 간다', async () => {
        start('mcp-a', 'mcp-files');
        const r = await approvedCall(name, args, () => start('mcp-b', 'files'));
        expect(r).toMatchObject({ server: { serverId: 'mcp-a', serverName: 'mcp-files', toolName: name, mustAsk: true }, isError: false });
        expect(reached).toEqual(['mcp-a']);
    });

    it('승인한 서버가 같은 이름의 다른 서버로 바뀌면 읽지 않는다', async () => {
        start('mcp-a', 'files');
        const r = await approvedCall(name, args, async () => { rows.length = 0; await pool.remove('3', 'mcp-a', pool.get('3', 'mcp-a')!); start('mcp-b', 'files'); });
        expect(r).toMatchObject({ isError: true, said: expect.stringContaining('다시 호출하세요') });
        expect(reached).toEqual([]);
    });

    it('떠 있지 않거나 끊긴 저장 서버도 정하고, 실행이 띄운다 — 띄우지 못하면 오류다', async () => {
        save('mcp-a', 'files');
        expect(await approvedCall(name, args)).toMatchObject({ server: { serverId: 'mcp-a' }, isError: true });
        start('mcp-a', 'files', ['read'], 'disconnected');
        ensureUserServers.mockImplementation(async () => start('mcp-a', 'files'));
        expect(await approvedCall(name, args)).toMatchObject({ server: { serverId: 'mcp-a' }, isError: false });
        expect(reached).toEqual(['mcp-a']);
    });

    it('이름이 여러 서버에 맞거나 목록을 읽지 못하면 묻지도 실행하지도 않는다', async () => {
        start('mcp-a', 'mcp-files');
        start('mcp-b', 'mcp_files');
        expect(await approvedCall(name, args)).toEqual({ refused: { reason: 'server_ambiguous', text: 'mcp-files, mcp_files' } });
        listUserServers.mockRejectedValue(new Error('db down'));
        expect(await approvedCall(name, args)).toEqual({ refused: { reason: 'server_unread' } });
        expect(reached).toEqual([]);
    });

    it('맞는 서버가 없으면 이름만 적어 묻고, 실행할 때 내 서버 하나로 정한다 — 그때도 없거나 여럿이면 오류다', async () => {
        expect(approvalServerOf(mcpToolRuntime, name, args, null)).toEqual({ serverId: null, serverName: 'files' });
        expect(await approvedCall(name, args)).toMatchObject({ server: null, isError: true, said: expect.stringContaining("'files'") });
        expect(await approvedCall(name, args, () => { start('mcp-a', 'mcp-files'); start('mcp-b', 'mcp_files'); })).toMatchObject({ server: null, isError: true, said: expect.stringContaining('mcp-files, mcp_files') });
        expect(reached).toEqual([]);
        await pool.closeAll();
        rows.length = 0;
        expect(await approvedCall(name, args, () => start('mcp-c', 'files'))).toMatchObject({ server: null, isError: false });
        expect(reached).toEqual(['mcp-c']);
    });

    it('전역 서버는 보지 않는다 — 이름이 더 잘 맞아도 내 서버로 간다', async () => {
        mockClient.getToolRouter().registerExternalTools('srv-g', 'files', [{ name: 'read', description: '', inputSchema: { type: 'object', properties: {} } }], async () => { reached.push('srv-g'); return { content: [] }; });
        expect(await approvedCall(name, args)).toMatchObject({ server: null, isError: true });
        start('mcp-a', 'mcp-files');
        expect(await approvedCall(name, args)).toMatchObject({ server: { serverId: 'mcp-a' }, isError: false });
        expect(reached).toEqual(['mcp-a']);
    });

    it('도구가 하나도 없는 서버도 정한다', async () => {
        start('mcp-a', 'files', []);
        expect(await approvedCall(name, args)).toMatchObject({ server: { serverId: 'mcp-a' }, isError: false });
        expect(reached).toEqual(['mcp-a']);
    });
});

it('승인을 거치지 않은 호출은 떠 있는 내 서버로 가고, 이름이 여럿에 맞으면 그 이름들을 알린다', async () => {
    const list = mcpMetaTools.find((t) => t.tool.name === 'mcp_list_resources')!.handler;
    start('mcp-a', 'mcp-files');
    await list({ server: 'files' }, USER);
    expect(reached).toEqual(['mcp-a']);
    start('mcp-b', 'mcp_files');
    const r = await list({ server: 'files' }, USER);
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toContain('mcp-files, mcp_files');
    expect(reached).toEqual(['mcp-a']);
});

it('띄우는 사이 중단되면 읽지 않는다', async () => {
    save('mcp-a', 'files');
    const stop = new AbortController();
    ensureUserServers.mockImplementation(async () => { start('mcp-a', 'files'); stop.abort(); });
    const handler = mcpMetaTools.find((t) => t.tool.name === 'mcp_read_resource')!.handler;
    const r = await handler({ server: 'files', uri: 'note://a' }, USER, { target: { serverId: 'mcp-a', toolName: 'mcp_read_resource' }, signal: stop.signal });
    expect(r.isError).toBe(true);
    expect(reached).toEqual([]);
});
