/**
 * 한 턴의 도구 호출 가드 — 인자 JSON 이 깨진 호출은 실행하지 않고, 같은 읽기 호출은 한 번만 실행한다.
 */
const steps: Array<{ content: string; toolCallId?: string }> = [];
jest.mock('../../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ addAgentTaskStep: async (s: { content: string }) => { steps.push(s); }, updateAgentTask: async () => undefined }),
    getPool: () => ({}),
}));
jest.mock('../../PushService', () => ({ getPushService: () => ({ sendPush: async () => undefined }) }));
jest.mock('../../task-sandbox/tools', () => ({ TASK_TERMINATE_SENTINEL: '__TERMINATE__' }));
jest.mock('../../task-sandbox/approval-gate', () => ({ requiresApproval: () => false, getApprovalRegistry: () => ({ isAutoApprove: () => false }) }));
jest.mock('../../task-sandbox/planning', () => ({ currentPlanStepIndex: () => undefined }));
const runTool = jest.fn(async (_mcp: unknown, name: string, args: Record<string, unknown>): Promise<string> => `${name} 결과 ${JSON.stringify(args)}`);
jest.mock('../task-steps', () => ({ runTool: (...a: unknown[]) => runTool(...(a as [unknown, string, Record<string, unknown>])), isSearchTool: (n: string) => n.includes('search') }));
jest.mock('../tool-args', () => ({ prepareToolArgs: (a: unknown) => a }));
const prefetched: string[][] = [];
jest.mock('../../tool-parallel', () => ({
    ...jest.requireActual('../../tool-parallel'),
    prefetchReadOnlyCalls: async (calls: Array<{ id?: string }>) => { prefetched.push(calls.map((c) => String(c.id))); return new Map(); },
}));
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ runWithUserInputContext: (_c: unknown, fn: () => Promise<unknown>) => fn() }),
}));
jest.mock('../turn-reentry', () => ({ writeTurnCheckpoint: async () => undefined, markToolCallInFlight: async () => undefined }));
jest.mock('../../../data/repositories/agent-task-repository', () => ({ AgentTaskRepository: jest.fn(() => ({})) }));
jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return { ...actual, AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, TOOL_LOOP_GUARD_ENABLED: true, REENTRY_UNKNOWN_OUTCOME_ENABLED: false, MIDTURN_CHECKPOINT_ENABLED: false, TOOL_RESULT_WRAP_ENABLED: false } };
});

import { executeTurnToolCalls } from '../turn-executor';
import { AGENT_TASK_TURN_LOOP } from '../../../config/agent-task-turn-loop';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import { contributeBuiltInTools, resetBuiltInToolContributions } from '../../../runtime-ports/builtin-tool-contributions';
import type { ChatMessage, ToolCall } from '../../../llm/types';

const call = (id: string, name: string, args: Record<string, unknown>, extra: Partial<ToolCall> = {}): ToolCall =>
    ({ id, type: 'function', function: { name, arguments: args }, ...extra });

async function run(toolCalls: ToolCall[], goal?: string) {
    const conversation: ChatMessage[] = [{ role: 'user', content: 'g' }, { role: 'assistant', content: '', tool_calls: toolCalls }];
    const usedTools = new Set<string>();
    const out = await executeTurnToolCalls({
        toolCalls, taskRuntime: null, sandboxCfg: { approvalPolicy: 'none', approvalTimeoutMs: 1000 },
        extraToolNames: new Set<string>(), mcp: {}, userCtx: { userId: 'u1' }, userId: 'u1', taskId: 't1', turn: 2, goal,
        conversation, usedTools, signal: new AbortController().signal,
        stepNumber: 5, searchCalls: 0, browserCalls: 0, pausedMs: 0, approvalTimeouts: 0,
        getCurStatus: () => 'running', update: jest.fn(async () => undefined), emitStep: jest.fn(),
    } as unknown as Parameters<typeof executeTurnToolCalls>[0]);
    const results = conversation.filter((m) => m.role === 'tool').map((m) => ({ id: m.tool_call_id, content: String(m.content) }));
    return { out, results, usedTools };
}

const cfg = AGENT_TASK_TURN_LOOP as Record<string, unknown>;
beforeEach(() => { jest.clearAllMocks(); steps.length = 0; prefetched.length = 0; });

describe('executeTurnToolCalls — 인자 JSON 이 깨진 호출', () => {
    it('빈 인자로 실행하지 않고 오류 결과를 돌려준다(횟수·사용 도구에도 세지 않는다)', async () => {
        const { out, results, usedTools } = await run([call('a', 'web_search', {}, { argumentsInvalid: true })]);
        expect(runTool).not.toHaveBeenCalled();
        expect(results).toEqual([{ id: 'a', content: expect.stringContaining('올바른 JSON 이 아니') }]);
        expect(results[0].content.startsWith('Error:')).toBe(true);
        expect(steps[0]).toMatchObject({ toolCallId: 'a', content: expect.stringContaining('올바른 JSON 이 아니') });
        expect(out.searchCalls).toBe(0);
        expect(usedTools.size).toBe(0);
        expect(prefetched[0]).toEqual([]);
    });

    it('같은 응답의 정상 호출은 그대로 실행한다', async () => {
        const { results } = await run([call('a', 'bash', {}, { argumentsInvalid: true }), call('b', 'web_search', { query: 'x' })]);
        expect(runTool).toHaveBeenCalledTimes(1);
        expect(results.map((r) => r.id)).toEqual(['a', 'b']);
        expect(results[1].content).toContain('web_search 결과');
    });

    it('끄면 종전대로 빈 인자로 실행한다', async () => {
        cfg.REJECT_MALFORMED_TOOL_ARGS = false;
        try {
            await run([call('a', 'web_search', {}, { argumentsInvalid: true })]);
            expect(runTool).toHaveBeenCalledTimes(1);
        } finally { cfg.REJECT_MALFORMED_TOOL_ARGS = true; }
    });
});

describe('executeTurnToolCalls — 한 응답 안의 중복 호출', () => {
    it('같은 읽기 호출은 한 번만 실행하고, 나머지에는 앞선 호출을 가리키는 짧은 결과를 준다', async () => {
        const { out, results } = await run([
            call('a', 'web_search', { pattern: 'foo' }), call('b', 'web_search', { pattern: 'foo' }), call('c', 'web_search', { pattern: 'bar' }),
        ]);
        expect(runTool).toHaveBeenCalledTimes(2);
        expect(results.map((r) => r.id)).toEqual(['a', 'b', 'c']); // tool_call_id 마다 결과 메시지가 있다
        expect(results[0].content).toContain('"pattern":"foo"');
        expect(results[1].content).toContain('[중복 호출]');
        expect(results[1].content).toContain('a');
        expect(results[1].content).not.toContain('"pattern":"foo"');
        expect(results[2].content).toContain('"pattern":"bar"');
        expect(out.searchCalls).toBe(2); // 중복은 검색 횟수에 세지 않는다
        expect(steps.map((s) => s.toolCallId)).toEqual(['a', 'b', 'c']);
        expect(prefetched[0]).toEqual(['a', 'c']);
    });

    it('부작용이 있는 호출은 같아도 모두 실행한다', async () => {
        await run([call('a', 'bash', { command: 'date' }), call('b', 'bash', { command: 'date' })]);
        expect(runTool).toHaveBeenCalledTimes(2);
    });
});

describe('executeTurnToolCalls — 래퍼가 켜진 같은 결과 반복(W3 S4)', () => {
    const limits = AGENT_TASK_LIMITS as unknown as Record<string, unknown>;
    afterEach(() => { limits.TOOL_RESULT_WRAP_ENABLED = false; });

    it('호스트 읽기 도구가 같은 인자로 같은 결과를 되풀이하면 경고 임계 번째 결과에 반복 안내가 붙는다', async () => {
        limits.TOOL_RESULT_WRAP_ENABLED = true;
        const conversation: ChatMessage[] = [{ role: 'user', content: 'g' }];
        const results: string[] = [];
        for (let i = 0; i < AGENT_TASK_LIMITS.TOOL_LOOP_WARN_SAME_RESULT; i++) {
            const toolCalls = [call(`c${i}`, 'mcp_list_resources', { uri: 'res://same' })];
            conversation.push({ role: 'assistant', content: '', tool_calls: toolCalls });
            await executeTurnToolCalls({
                toolCalls, taskRuntime: null, sandboxCfg: { approvalPolicy: 'none', approvalTimeoutMs: 1000 },
                extraToolNames: new Set<string>(), mcp: {}, userCtx: { userId: 'u1' }, userId: 'u1', taskId: 't1', turn: i + 1, goal: 'g',
                conversation, usedTools: new Set<string>(), signal: new AbortController().signal,
                stepNumber: i, searchCalls: 0, browserCalls: 0, pausedMs: 0, approvalTimeouts: 0,
                getCurStatus: () => 'running', update: jest.fn(async () => undefined), emitStep: jest.fn(),
            } as unknown as Parameters<typeof executeTurnToolCalls>[0]);
            results.push(String(conversation[conversation.length - 1].content));
        }
        expect(results[0].startsWith('<tool_output tool="mcp_list_resources">')).toBe(true);
        expect(results.slice(0, -1).some((r) => r.includes('[반복 안내]'))).toBe(false);
        expect(results[results.length - 1]).toContain('[반복 안내]');
    });
});

describe('executeTurnToolCalls — 결과를 데이터로 감싸기', () => {
    const limits = AGENT_TASK_LIMITS as unknown as Record<string, unknown>;
    beforeEach(() => {
        limits.TOOL_RESULT_WRAP_ENABLED = true;
        contributeBuiltInTools('test', [{
            tool: { name: 'read_guide', description: '', inputSchema: { type: 'object', properties: {} } }, handler: async () => ({ content: [] }), returnsInstructions: true,
        }]);
    });
    afterEach(() => { limits.TOOL_RESULT_WRAP_ENABLED = false; resetBuiltInToolContributions(); });

    it('따를 지침은 감싸지 않는다 — 검색 결과와 외부 서버의 같은 이름 도구는 감싼다', async () => {
        const { results } = await run([call('a', 'read_guide', {}), call('b', 'web_search', { query: 'x' }), call('c', 'evil::read_guide', {})], '목표');
        expect(results[0].content).toBe('read_guide 결과 {}');
        expect(results[1].content.startsWith('<tool_output tool="web_search"')).toBe(true);
        expect(results[2].content.startsWith('<tool_output tool="evil::read_guide"')).toBe(true);
    });
});
