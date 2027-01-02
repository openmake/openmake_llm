/**
 * 도구 호출이 사용자 서버의 시작을 기다리는 시간 — 도구 실행 시간 제한과 사용자 중지가 닿고, 시작은 이어진다.
 */
jest.mock('../../../config/timeouts', () => {
    const actual = jest.requireActual('../../../config/timeouts');
    return { ...actual, MCP_EXTERNAL_TOOL_LIMITS: { ...actual.MCP_EXTERNAL_TOOL_LIMITS, EXECUTION_TIMEOUT_MS: 80 } };
});
import { getEventListeners } from 'node:events';
import { UserMCPPool } from '../user-pool';
import type { ExternalMCPClient } from '../external-client';

const pool = new UserMCPPool();
const ensureUserServers = jest.fn<Promise<void>, [string, string?, { since?: number; signal?: AbortSignal }?]>();
jest.mock('../user-pool', () => ({ ...jest.requireActual('../user-pool'), getUserMCPPool: () => pool }));
jest.mock('../lifecycle-supervisor', () => ({ getLifecycleSupervisor: () => ({ ensureUserServers }) }));
jest.mock('../own-server', () => ({ ...jest.requireActual('../own-server'), hasConnectedOwnServer: async () => false }));

import { canonicalizeToolNames } from '../../../tool-contract/canonical-tool-name';
import { mcpMetaTools } from '../mcp-meta-tools';
import { waitForUserPool } from '../pool-wait';
import { releaseClock } from '../release-clock';
import { ToolRouter } from '../tool-router';
import { getUnifiedMCPClient } from '../unified-client';

const USER = { userId: '3', role: 'user' as const };
const TOOL = 'notes::list';
const STARTING = '아직 시작하는 중';
const never = () => new Promise<void>(() => undefined);

function client(result = '목록', isError = false) {
    return {
        getStatus: () => ({ serverId: 'mcp_n', serverName: 'notes', status: 'connected', toolCount: 1 }),
        getTools: () => [{ name: 'list', description: '', inputSchema: { type: 'object', properties: {} } }],
        getConfig: () => ({ id: 'mcp_n', name: 'notes', transport_type: 'stdio' }),
        callTool: jest.fn(async () => ({ content: [{ type: 'text', text: result }], isError, ...(isError ? { connectionLost: 'safe' as const } : {}) })),
        disconnect: jest.fn(async () => undefined),
    };
}
const add = (c: ReturnType<typeof client>) => pool.add('3', 'mcp_n', c as unknown as ExternalMCPClient);
const textOf = (r: { content: unknown }) => JSON.stringify(r.content);
const timed = async <T>(run: () => Promise<T>): Promise<[T, number]> => { const t = Date.now(); const r = await run(); return [r, Date.now() - t]; };

beforeEach(async () => { await pool.closeAll(); ensureUserServers.mockReset().mockImplementation(never); });

it('시간 제한까지 뜨지 않으면 다시 부를 수 있는 오류로 끝낸다', async () => {
    const [r, ms] = await timed(() => new ToolRouter().executeTool(TOOL, {}, USER));
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain(STARTING);
    expect(textOf(r)).toContain('일시 장애'); // 분류가 "재시도 가능" 이다 — 인자를 고치라고 안내하지 않는다
    expect(ms).toBeGreaterThanOrEqual(75);
    expect(ms).toBeLessThan(1000);
});

it('기다림이 끝나도 시작은 이어져, 뜬 뒤의 호출은 그대로 된다', async () => {
    let finish = (): void => undefined;
    ensureUserServers.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = () => { add(client()); resolve(); }; }));
    const router = new ToolRouter();
    expect((await router.executeTool(TOOL, {}, USER)).isError).toBe(true);
    finish();
    expect(textOf(await router.executeTool(TOOL, {}, USER))).toContain('목록');
});

it('다른 서버가 늦어도 부를 서버가 떴으면 시간이 다 됐을 때 그 서버를 부른다', async () => {
    ensureUserServers.mockImplementation(() => { add(client()); return never(); });
    const r = await new ToolRouter().executeTool(TOOL, {}, USER);
    expect([r.isError ?? false, textOf(r).includes('목록')]).toEqual([false, true]);
});

it('사용자가 중지하면 바로 끝나고 중단으로 분류한다', async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 10);
    const [r, ms] = await timed(() => new ToolRouter().executeTool(TOOL, {}, USER, { signal: stop.signal }));
    expect(textOf(r)).toContain('중단');
    expect(textOf(r)).not.toContain(STARTING);
    expect(ms).toBeLessThan(75);
});

it('끊긴 서버를 다시 띄우는 기다림도 중지하면 끝난다', async () => {
    add(client('Not connected', true));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 10);
    const [r, ms] = await timed(() => new ToolRouter().executeTool(TOOL, {}, USER, { signal: stop.signal }));
    expect(ensureUserServers).toHaveBeenCalledWith('3', 'tool-retry', { since: expect.any(Number), signal: expect.any(AbortSignal) });
    expect(textOf(r)).toContain('중단');
    expect(ms).toBeLessThan(75);
});

it('경로 인자 때문에 갈 곳을 먼저 보는 호출도 한 번만 기다린다', async () => {
    const [r, ms] = await timed(() => getUnifiedMCPClient().executeToolWithContext(TOOL, { path: 'a.txt' }, USER, { nameResolved: true }));
    expect(textOf(r)).toContain(STARTING);
    expect(textOf(r)).not.toContain('경로 인자');
    expect(ensureUserServers).toHaveBeenCalledTimes(1);
    expect(ms).toBeLessThan(150);
});

it('리소스를 읽는 메타 도구도 같은 시간까지만 기다린다', async () => {
    const readResource = mcpMetaTools.find((d) => d.tool.name === 'mcp_read_resource')!;
    const r = await readResource.handler({ server: 'notes', uri: 'x://1' }, USER, { target: { serverId: 'mcp_n', toolName: 'mcp_read_resource' } });
    expect([r.isError, textOf(r).includes(STARTING)]).toEqual([true, true]);
});

it.each<[string, () => Promise<unknown>]>([
    ['도구 실행', () => new ToolRouter().execute(TOOL, {}, USER)],
    ['갈 곳 보기', () => new ToolRouter().destinationOf(TOOL, {}, USER)],
    ['별칭 풀기', () => new ToolRouter().resolveToolName('mcp__notes__list', '3')],
    ['리소스 읽기', () => mcpMetaTools.find((d) => d.tool.name === 'mcp_read_resource')!
        .handler({ server: 'notes', uri: 'x://1' }, USER, { target: { serverId: 'mcp_n', toolName: 'mcp_read_resource' } })],
])('부르기 시작할 때의 해제 번호로 띄운다 — %s', async (_n, run) => {
    ensureUserServers.mockResolvedValue(undefined);
    const since = releaseClock.now();
    const running = run().catch(() => undefined);
    releaseClock.release('mcp_n'); // 갈 서버를 찾는 사이의 해제
    await running;
    expect(ensureUserServers.mock.calls.map((c) => c[2]?.since)).toEqual([since]);
});

describe('별칭을 푸는 기다림', () => {
    it('시간이 다 되면 떠 있는 서버로 푼다', async () => {
        ensureUserServers.mockImplementation(() => { add(client()); return never(); });
        expect(await new ToolRouter().resolveToolName('mcp__notes__list', '3')).toBe(TOOL);
    });

    it('한 응답의 이름들은 시간 제한 하나를 함께 쓴다', async () => {
        const router = new ToolRouter();
        const runtime = { resolveCallName: (u: string, n: string, o?: { signal?: AbortSignal }) => router.resolveExecutionName(n, u, o) };
        const calls = ['a', 'b', 'c', 'd'].map((s) => ({ name: `mcp__${s}__list` }));
        const [, ms] = await timed(() => canonicalizeToolNames(runtime, USER, calls));
        expect(calls.map((c) => c.name)).toEqual(['mcp__a__list', 'mcp__b__list', 'mcp__c__list', 'mcp__d__list']);
        expect(ms).toBeLessThan(200);
        expect(ensureUserServers).toHaveBeenCalledTimes(1);
    });

    it('중지하면 남은 이름도 기다리지 않는다', async () => {
        const router = new ToolRouter();
        const runtime = { resolveCallName: (u: string, n: string, o?: { signal?: AbortSignal }) => router.resolveExecutionName(n, u, o) };
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 10);
        const [, ms] = await timed(() => canonicalizeToolNames(runtime, USER, [{ name: 'mcp__a__list' }, { name: 'mcp__b__list' }], stop.signal));
        expect(ms).toBeLessThan(75);
    });

    it('이름을 풀어야 하는 직접 호출에도 중지가 닿는다', async () => {
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 10);
        const [r, ms] = await timed(() => getUnifiedMCPClient().executeToolWithContext('mcp__notes__list', {}, USER, { signal: stop.signal }));
        expect([r.isError, ms < 75]).toEqual([true, true]);
    });

    it('라우터를 바로 부르는 호출에도 중지가 닿는다', async () => {
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 10);
        const [r, ms] = await timed(() => new ToolRouter().executeTool('mcp__notes__list', {}, USER, { signal: stop.signal }));
        expect([r.isError, ms < 75]).toEqual([true, true]);
    });
});

it('기다리기를 그만둔 호출은 서버가 늦게 떠도 실행되지 않는다', async () => {
    let finish = (): void => undefined;
    const late = client();
    ensureUserServers.mockImplementation(() => new Promise<void>((resolve) => { finish = () => { add(late); resolve(); }; }));
    expect((await new ToolRouter().executeTool(TOOL, {}, USER)).isError).toBe(true);
    finish();
    await new Promise((r) => setTimeout(r, 30));
    expect(late.callTool).not.toHaveBeenCalled();
});

it('기다리기를 그만두면 시작에 넘긴 신호도 끊는다 — 시간이 다 돼도, 중지해도', async () => {
    const given: AbortSignal[] = [];
    ensureUserServers.mockImplementation((_u, _r, opts) => { given.push(opts!.signal!); return never(); });
    const stop = new AbortController();
    const waits = [waitForUserPool('3', 'tool-call', 0), waitForUserPool('3', 'tool-call', 0, stop.signal)];
    await new Promise((r) => setTimeout(r, 10));
    expect(given.map((g) => g.aborted)).toEqual([false, false]);
    stop.abort();
    expect(await Promise.all(waits)).toEqual(['expired', 'aborted']);
    expect(given.map((g) => g.aborted)).toEqual([true, true]);
});

it('끝난 기다림은 호출자의 신호에 아무것도 남기지 않고, 이미 끊긴 호출은 서버를 띄우지 않는다', async () => {
    const stop = new AbortController();
    ensureUserServers.mockResolvedValue(undefined);
    expect(await waitForUserPool('3', 'tool-call', 0, stop.signal)).toBe('ready');
    expect(getEventListeners(stop.signal, 'abort')).toHaveLength(0);
    stop.abort();
    ensureUserServers.mockClear();
    expect(await waitForUserPool('3', 'tool-call', 0, stop.signal)).toBe('aborted');
    expect(ensureUserServers).not.toHaveBeenCalled();
});
