/**
 * 에이전트 턴의 글 도구 호출 복구(turn-response) — 모델이 본문에 쓴 wire 이름(`a__b`)을 이 턴에 보낸 도구의 원래 이름(`a::b`)으로 되돌린다.
 * 구조화 tool_calls 는 LLMClient 경계(stream-parser)가 되돌리고, 본문 복구는 경계 밖이라 응답에 연결된 코덱을 쓴다.
 */
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ addAgentTaskStep: async () => undefined }), getPool: () => ({}) }));

import { normalizeTurnToolCalls } from '../turn-response';
import { ToolNameCodec } from '../../../providers/tool-name-codec';
import { getToolRuntime, registerToolRuntime, resetToolRuntime } from '../../../runtime-ports/tool-runtime';

const MCP = 'agentic-qe-fleet-original::security_scan_comprehensive';
function response(content: string) {
    const codec = new ToolNameCodec();
    codec.register('bash');
    codec.register(MCP);
    return codec.bindResponse({ content });
}
const base = { finalTurnReason: null, taskId: 't', userCtx: { userId: 'u' }, turn: 0, conversation: [], stepNumber: 1, emitStep: jest.fn() };

describe('normalizeTurnToolCalls — 글로 새어 나온 호출의 이름', () => {
    it('Hermes 형식 본문의 wire 이름을 보낸 도구의 원래 이름으로 되돌린다', async () => {
        const result = response('<tool_call>{"name":"agentic-qe-fleet-original__security_scan_comprehensive","arguments":{"target":"repo"}}</tool_call>');
        await normalizeTurnToolCalls({ ...base, result });
        expect((result as { tool_calls?: Array<{ function: { name: string } }> }).tool_calls?.map((c) => c.function.name)).toEqual([MCP]);
    });

    it('같은 이름이라도 응답별로 해당 요청의 매핑만 적용한다', async () => {
        const content = '<invoke name="a__b"></invoke>';
        for (const name of ['a::b', 'a__b', 'a..b']) {
            const codec = new ToolNameCodec();
            codec.register(name);
            const result = codec.bindResponse({ content });
            await normalizeTurnToolCalls({ ...base, result });
            expect(result).toMatchObject({ tool_calls: [{ function: { name } }] });
        }
    });

    it('Anthropic 형식·원래 이름으로 쓴 호출·보내지 않은 이름은 그대로', async () => {
        const result = response(`<invoke name="${MCP}"></invoke><invoke name="bash"></invoke><invoke name="x__y"></invoke>`);
        await normalizeTurnToolCalls({ ...base, result });
        expect((result as { tool_calls?: Array<{ function: { name: string } }> }).tool_calls?.map((c) => c.function.name)).toEqual([MCP, 'bash', 'x__y']);
    });
});

describe('normalizeTurnToolCalls — 별칭 이름(mcp__서버__도구)', () => {
    const resolveCallName = jest.fn(async (_userId: string, name: string, _opts?: { startServers?: boolean; signal?: AbortSignal }) => name.replace(/^mcp__srv__/, 'srv::'));
    beforeEach(() => { resolveCallName.mockClear(); registerToolRuntime({ ...getToolRuntime(), resolveCallName }); });
    afterEach(() => resetToolRuntime());

    it.each([[undefined, true], [true, false]])('실제 이름으로 바꾸고, 내부 전용 작업(%s)이면 쉬던 서버를 띄우지 않는다', async (egressInternalOnly, startServers) => {
        const result = { content: '', tool_calls: [{ id: 'c1', type: 'function' as const, function: { name: 'mcp__srv__create_item', arguments: {} } }] };
        await normalizeTurnToolCalls({ ...base, userCtx: { userId: 'u', ...(egressInternalOnly ? { egressInternalOnly } : {}) }, result });
        expect(result.tool_calls[0].function.name).toBe('srv::create_item');
        expect(resolveCallName).toHaveBeenCalledWith('u', 'mcp__srv__create_item', { startServers, signal: expect.any(AbortSignal) });
    });

    it('이름을 풀려고 서버를 기다리는 동안에도 작업의 중단이 닿는다', async () => {
        const stop = new AbortController();
        const result = { content: '', tool_calls: [{ id: 'c1', type: 'function' as const, function: { name: 'mcp__srv__create_item', arguments: {} } }] };
        await normalizeTurnToolCalls({ ...base, result, signal: stop.signal });
        stop.abort();
        expect(resolveCallName.mock.calls[0][2]?.signal?.aborted).toBe(true);
    });
});
