/**
 * ToolRouter — 서버가 일부만 연결된 순간의 별칭 해석(2026-12-27).
 *
 * 앱 재시작 직후처럼 서버가 하나씩 붙는 동안 불확실한 후보로 바로 보내지 않고 풀을 보장한 뒤 다시 해석한다.
 * 계속 불확실한 별칭만 잠시 보장을 건너뛰고, 후보가 없는 호출은 항상 보장한다.
 */
import { UserMCPPool } from '../user-pool';
import type { ExternalMCPClient } from '../external-client';
const pool = new UserMCPPool();
const ensureUserServers = jest.fn<Promise<void>, [string, string?]>();
jest.mock('../user-pool', () => ({ ...jest.requireActual('../user-pool'), getUserMCPPool: () => pool }));
jest.mock('../lifecycle-supervisor', () => ({ getLifecycleSupervisor: () => ({ ensureUserServers }) }));
import { ToolRouter } from '../tool-router';
const USER = { userId: '3', role: 'user' as const };
const mk = (id: string, name: string, key: string, ext: string) => ({
    id,
    name,
    getStatus: () => ({ serverId: id, serverName: name, status: 'connected', toolCount: 1 }),
    getTools: () => [{ name: 'fleet_status', description: '', inputSchema: { type: 'object', properties: {} } }],
    getConfig: () => ({ id, name, transport_type: 'stdio', alias_server_key: key, alias_extension_name: ext }),
    callTool: jest.fn(async () => ({ content: [{ type: 'text', text: name }] })),
    disconnect: jest.fn(async () => undefined),
});
const plain = () => mk('mcp_a', 'agentic-qe', 'agentic-qe', 'agentic-qe'),
    fleet = () => mk('mcp_b', 'agentic-qe-fleet-original', 'agentic-qe', 'agentic-qe-fleet');
const add = (c: ReturnType<typeof mk>) => pool.add('3', c.id, c as unknown as ExternalMCPClient);
const call = async (n: string) => {
    const r = new ToolRouter();
    const checked = await r.resolveExecutionName(n, '3');
    const x = await r.executeTool(n, {}, USER);
    return { checked, ran: String((x.content[0] as { text?: string }).text).slice(0, 40) };
};
beforeEach(async () => {
    await pool.closeAll();
    ensureUserServers.mockReset();
    ensureUserServers.mockResolvedValue(undefined);
});
const KEY = 'mcp__agentic-qe__fleet_status',
    PLUG = 'mcp__plugin_agentic-qe-fleet_agentic-qe__fleet_status';
const F = 'agentic-qe-fleet-original',
    A = 'agentic-qe';
it('둘 다 연결: 키 표기 → agentic-qe, 플러그인 표기 → fleet', async () => {
    add(plain());
    add(fleet());
    expect((await call(KEY)).ran).toBe(A);
    expect((await call(PLUG)).ran).toBe(F);
});
it('삭제 후: 두 표기 모두 fleet', async () => {
    add(fleet());
    expect((await call(KEY)).ran).toBe(F);
    expect((await call(PLUG)).ran).toBe(F);
});
it('A. fleet 만 먼저 연결된 순간의 키 표기는 다시 연결해 agentic-qe 로', async () => {
    add(fleet());
    ensureUserServers.mockImplementation(async () => {
        if (!pool.has('3', 'mcp_a')) add(plain());
    });
    expect(await call(KEY)).toEqual({ checked: `${A}::fleet_status`, ran: A });
});
it('B. agentic-qe 만 먼저 연결된 순간의 플러그인 표기는 다시 연결해 fleet 으로', async () => {
    add(plain());
    ensureUserServers.mockImplementation(async () => {
        if (!pool.has('3', 'mcp_b')) add(fleet());
    });
    expect(await call(PLUG)).toEqual({ checked: `${F}::fleet_status`, ran: F });
});
it('C. fleet 플러그인이 아예 없으면 종전처럼 agentic-qe 로', async () => {
    add(plain());
    expect((await call(PLUG)).ran).toBe(A);
});

const later = (f: () => void) => async () => {
    await new Promise((r) => setTimeout(r, 40));
    f();
};
it('D. 한쪽만 연결된 순간에 두 도구를 동시에 불러도 둘 다 제 서버로', async () => {
    add(fleet());
    ensureUserServers.mockImplementation(
        later(() => {
            if (!pool.has('3', 'mcp_a')) add(plain());
        }),
    );
    const r = new ToolRouter();
    const go = async () => String(((await r.executeTool(KEY, {}, USER)).content[0] as { text?: string }).text);
    const p1 = go();
    await new Promise((x) => setTimeout(x, 5));
    expect(await Promise.all([p1, go()])).toEqual([A, A]);
});
it('D2. 플러그인 표기도 동시에', async () => {
    add(plain());
    ensureUserServers.mockImplementation(
        later(() => {
            if (!pool.has('3', 'mcp_b')) add(fleet());
        }),
    );
    const r = new ToolRouter();
    const go = async () => String(((await r.executeTool(PLUG, {}, USER)).content[0] as { text?: string }).text);
    const p1 = go();
    await new Promise((x) => setTimeout(x, 5));
    expect(await Promise.all([p1, go()])).toEqual([F, F]);
});
it('E. 다시 연결해 찾은 뒤 곧바로 또 끊겨도 제 서버로', async () => {
    add(fleet());
    ensureUserServers.mockImplementation(async () => {
        if (!pool.has('3', 'mcp_a')) add(plain());
    });
    const r = new ToolRouter();
    const go = async () => String(((await r.executeTool(KEY, {}, USER)).content[0] as { text?: string }).text);
    expect(await go()).toBe(A);
    await pool.remove('3', 'mcp_a', pool.get('3', 'mcp_a')!);
    expect(await go()).toBe(A);
});
it('F. 삭제된 서버라 계속 불확실해도 풀 보장은 반복되지 않는다', async () => {
    add(fleet());
    const r = new ToolRouter();
    for (let i = 0; i < 5; i++) await r.executeTool(KEY, {}, USER);
    expect(ensureUserServers.mock.calls.length).toBeLessThanOrEqual(1);
});
it('F-2. 기다림이 끊긴 해석은 기억하지 않는다 — 다음 호출은 풀을 다시 보장한다', async () => {
    add(fleet());
    const r = new ToolRouter();
    await r.resolveExecutionName(KEY, '3', { signal: AbortSignal.abort() });
    expect(ensureUserServers).not.toHaveBeenCalled();
    await r.resolveExecutionName(KEY, '3');
    expect(ensureUserServers).toHaveBeenCalledTimes(1);
});
it('G. 사용자가 다르면 서로 막지 않는다', async () => {
    const r = new ToolRouter();
    add(fleet());
    pool.add('4', 'mcp_b', fleet() as unknown as ExternalMCPClient);
    await r.resolveExecutionName(KEY, '3');
    await r.resolveExecutionName(KEY, '4');
    expect(ensureUserServers.mock.calls.map((c) => c[0])).toEqual(['3', '4']);
});
it('H. 연결이 모두 끊긴 상태에서 두 도구를 동시에 불러도 둘 다 찾는다', async () => {
    ensureUserServers.mockImplementation(
        later(() => {
            if (!pool.has('3', 'mcp_a')) add(plain());
        }),
    );
    const r = new ToolRouter();
    const go = async () => String(((await r.executeTool(KEY, {}, USER)).content[0] as { text?: string }).text).slice(0, 30);
    const p1 = go();
    await new Promise((x) => setTimeout(x, 5));
    expect(await Promise.all([p1, go()])).toEqual([A, A]);
});
it('I. 다시 찾은 뒤 모두 끊겨도 바로 다시 찾는다', async () => {
    ensureUserServers.mockImplementation(async () => {
        if (!pool.has('3', 'mcp_a')) add(plain());
    });
    const r = new ToolRouter();
    const go = async () => String(((await r.executeTool(KEY, {}, USER)).content[0] as { text?: string }).text).slice(0, 30);
    expect(await go()).toBe(A);
    await pool.closeAll();
    expect(await go()).toBe(A);
});
