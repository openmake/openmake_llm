/**
 * ToolRouter — 끊긴 사용자 MCP 서버 복구 후 실행 (2026-09-15).
 *
 * 배경: open-design MCP(stdio)가 30분 유휴 종료한 뒤 LLM 의 첫 도구 호출이 "Not connected" 로 실패했다.
 * 라우터는 끊긴 client 를 빼고, 풀에 없으면 supervisor 로 풀을 보장한 뒤 한 번만 다시 실행해야 한다.
 */
import { UserMCPPool } from '../user-pool';
import type { ExternalMCPClient } from '../external-client';
import type { MCPToolResult } from '../../../tool-contract/types';

const pool = new UserMCPPool();
const ensureUserServers = jest.fn<Promise<void>, [string, string?, { since?: number }?]>();

jest.mock('../user-pool', () => ({ ...jest.requireActual('../user-pool'), getUserMCPPool: () => pool }));
jest.mock('../lifecycle-supervisor', () => ({ getLifecycleSupervisor: () => ({ ensureUserServers }) }));

import { releaseClock } from '../release-clock';
import { unknownOutcomeNotice } from '../call-outcome-prompt';
import { ToolRouter } from '../tool-router';

const USER = { userId: '3', role: 'user' as const };
const TOOL = 'open-design::list_projects';

function fakeClient(opts: { status?: string; result?: MCPToolResult } = {}) {
    const client = {
        status: opts.status ?? 'connected',
        getStatus() { return { serverId: 'mcp_3_od', serverName: 'open-design', status: this.status, toolCount: 1 }; },
        getTools: () => [{ name: 'list_projects', description: '', inputSchema: { type: 'object', properties: {} } }],
        getConfig: () => ({ id: 'mcp_3_od', name: 'open-design', transport_type: 'stdio' }),
        callTool: jest.fn(async () => opts.result ?? { content: [{ type: 'text', text: '{"projects":[]}' }] }),
        disconnect: jest.fn(async () => undefined),
    };
    return client;
}
const asClient = (c: ReturnType<typeof fakeClient>) => c as unknown as ExternalMCPClient;

beforeEach(async () => {
    await pool.closeAll();
    ensureUserServers.mockReset();
});

describe('ToolRouter.executeTool — 끊긴 사용자 MCP 복구', () => {
    it('유휴 종료로 풀에서 빠진 서버는 풀을 보장한 뒤 실행한다', async () => {
        const fresh = fakeClient();
        ensureUserServers.mockImplementation(async () => { pool.add('3', 'mcp_3_od', asClient(fresh)); });

        const r = await new ToolRouter().executeTool(TOOL, {}, USER);

        expect(r.isError).toBeFalsy();
        expect(ensureUserServers).toHaveBeenCalledWith('3', 'tool-call', { since: expect.any(Number), signal: expect.any(AbortSignal) });
        expect(fresh.callTool).toHaveBeenCalledWith('list_projects', {}, { signal: expect.any(AbortSignal), onCall: expect.any(Function) });
    });

    it('풀에 남은 끊긴 client 는 호출하지 않고 빼낸 뒤 새 client 로 실행한다', async () => {
        const dead = fakeClient({ status: 'disconnected' });
        const fresh = fakeClient();
        pool.add('3', 'mcp_3_od', asClient(dead));
        ensureUserServers.mockImplementation(async () => { pool.add('3', 'mcp_3_od', asClient(fresh)); });

        const r = await new ToolRouter().executeTool(TOOL, {}, USER);

        expect(r.isError).toBeFalsy();
        expect(dead.callTool).not.toHaveBeenCalled();
        expect(dead.disconnect).toHaveBeenCalled();
        expect(fresh.callTool).toHaveBeenCalledTimes(1);
    });

    it('부르는 사이 새 연결로 바뀌었으면 그 연결은 닫지 않고 거기로 재시도한다', async () => {
        const stale = fakeClient();
        const fresh = fakeClient();
        pool.add('3', 'mcp_3_od', asClient(stale));
        stale.callTool.mockImplementation(async () => {
            pool.add('3', 'mcp_3_od', asClient(fresh));
            return { content: [{ type: 'text', text: 'Not connected' }], isError: true, connectionLost: 'safe' };
        });

        const r = await new ToolRouter().executeTool(TOOL, {}, USER);

        expect(r.isError).toBeFalsy();
        expect([fresh.disconnect.mock.calls.length, fresh.callTool.mock.calls.length]).toEqual([0, 1]);
    });

    it('호출이 "Not connected" 로 실패하면 재기동 후 1회만 재시도한다', async () => {
        const stale = fakeClient({ result: { content: [{ type: 'text', text: '도구 실행 오류 (open-design::list_projects): Not connected' }], isError: true, connectionLost: 'safe' } });
        const fresh = fakeClient();
        pool.add('3', 'mcp_3_od', asClient(stale));
        ensureUserServers.mockImplementation(async () => { pool.add('3', 'mcp_3_od', asClient(fresh)); });

        const r = await new ToolRouter().executeTool(TOOL, {}, USER);

        expect(r.isError).toBeFalsy();
        expect(stale.callTool).toHaveBeenCalledTimes(1);
        expect(ensureUserServers).toHaveBeenCalledWith('3', 'tool-retry', { since: expect.any(Number), signal: expect.any(AbortSignal) });
        expect(fresh.callTool).toHaveBeenCalledTimes(1);
    });

    it.each(['safe', 'unknown'] as const)('재시도까지 끊기면(%s) 세 번째로 부르지 않고, 다음 호출은 새 연결로 된다', async (again) => {
        /** 부르면 끊기는 연결 — 진짜 클라이언트처럼 상태도 내려간다 */
        const dying = (connectionLost: 'safe' | 'unknown') => {
            const c = fakeClient();
            c.callTool.mockImplementation(async () => { c.status = 'error'; return { content: [{ type: 'text', text: 'Not connected' }], isError: true, connectionLost }; });
            return c;
        };
        const [first, second, third] = [dying('safe'), dying(again), fakeClient()];
        pool.add('3', 'mcp_3_od', asClient(first));
        const next = [second, third];
        ensureUserServers.mockImplementation(async () => { if (!pool.get('3', 'mcp_3_od')) pool.add('3', 'mcp_3_od', asClient(next.shift()!)); });
        const calls = () => [first, second, third].map((c) => c.callTool.mock.calls.length);
        const router = new ToolRouter();

        expect((await router.executeTool(TOOL, {}, USER)).isError).toBe(true);
        expect([calls(), ensureUserServers.mock.calls.length]).toEqual([[1, 1, 0], 1]);

        expect((await router.executeTool(TOOL, {}, USER)).isError).toBeFalsy();
        expect([calls(), second.disconnect.mock.calls.length]).toEqual([[1, 1, 1], 1]);
    });

    it('이미 실행됐을 수 있는 호출은 다시 부르지 않고 그 안내를 돌려준다 — 끊긴 연결은 뺀다', async () => {
        const stale = fakeClient({ result: { content: [{ type: 'text', text: unknownOutcomeNotice('open-design::list_projects', 'ECONNRESET') }], isError: true, connectionLost: 'unknown' } });
        const fresh = fakeClient();
        pool.add('3', 'mcp_3_od', asClient(stale));
        ensureUserServers.mockImplementation(async () => { pool.add('3', 'mcp_3_od', asClient(fresh)); });

        const r = await new ToolRouter().executeTool(TOOL, {}, USER);

        expect(r.isError).toBe(true);
        expect(JSON.stringify(r.content)).toContain('같은 호출을 바로 반복하지 말고');
        expect([stale.callTool.mock.calls.length, fresh.callTool.mock.calls.length, ensureUserServers.mock.calls.length]).toEqual([1, 0, 0]);
        expect(pool.get('3', 'mcp_3_od')).toBeUndefined();
    });

    it('서버가 답한 오류는 글에 연결 얘기가 있어도 그대로 돌려주고 다시 부르지 않는다', async () => {
        const c = fakeClient({ result: { content: [{ type: 'text', text: 'db: connect ECONNREFUSED' }], isError: true } });
        pool.add('3', 'mcp_3_od', asClient(c));

        const r = await new ToolRouter().executeTool(TOOL, {}, USER);

        expect(JSON.stringify(r.content)).toContain('ECONNREFUSED');
        expect([c.callTool.mock.calls.length, c.disconnect.mock.calls.length]).toEqual([1, 0]);
    });

    describe('부르는 사이 사용자가 해제한 서버', () => {
        /** 부르는 사이 after 를 하고 연결이 끊겨 돌아오는 호출 */
        const dying = (after: () => void) => {
            const c = fakeClient();
            c.callTool.mockImplementation(async () => { after(); return { content: [{ type: 'text', text: 'Not connected' }], isError: true, connectionLost: 'safe' }; });
            pool.add('3', 'mcp_3_od', asClient(c));
            return c;
        };
        const unplug = () => { releaseClock.release('mcp_3_od'); void pool.remove('3', 'mcp_3_od', pool.get('3', 'mcp_3_od')!); };

        it('다시 띄우지도 부르지도 않고 끊긴 까닭을 돌려준다', async () => {
            const old = dying(unplug);

            const r = await new ToolRouter().executeTool(TOOL, {}, USER);

            expect([r.isError, JSON.stringify(r.content).includes('Not connected')]).toEqual([true, true]);
            expect([ensureUserServers.mock.calls.length, old.callTool.mock.calls.length]).toEqual([0, 1]);
        });

        it('사용자가 다시 연결해 두었으면 그 연결로 한 번 재시도한다', async () => {
            const fresh = fakeClient();
            dying(() => { unplug(); pool.add('3', 'mcp_3_od', asClient(fresh)); });

            const r = await new ToolRouter().executeTool(TOOL, {}, USER);

            expect(r.isError).toBeFalsy();
            expect([ensureUserServers.mock.calls.length, fresh.callTool.mock.calls.length, fresh.disconnect.mock.calls.length]).toEqual([0, 1, 0]);
        });

        it('다른 서버를 해제한 것은 복구를 막지 않는다 — 번호는 첫 호출 전의 것을 넘긴다', async () => {
            const fresh = fakeClient();
            const since = releaseClock.now();
            dying(() => { releaseClock.release('mcp_3_other'); });
            ensureUserServers.mockImplementation(async () => { pool.add('3', 'mcp_3_od', asClient(fresh)); });

            expect((await new ToolRouter().executeTool(TOOL, {}, USER)).isError).toBeFalsy();
            expect(ensureUserServers.mock.calls).toEqual([['3', 'tool-retry', { since, signal: expect.any(AbortSignal) }]]);
        });
    });

    it('재기동해도 서버가 없으면 not_found 로 끝난다 (무한 재시도 없음)', async () => {
        ensureUserServers.mockResolvedValue(undefined);

        const r = await new ToolRouter().executeTool(TOOL, {}, USER);

        expect(r.isError).toBe(true);
        expect(ensureUserServers).toHaveBeenCalledTimes(1);
    });
});
