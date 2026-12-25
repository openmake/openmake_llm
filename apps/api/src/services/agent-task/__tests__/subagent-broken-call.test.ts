/**
 * 하위 에이전트 — 인자가 깨져 `{}` 로 강등된 도구 호출은 실행하지 않고 모델에게 돌려준다(부모 턴과 같다).
 * 승인도 묻지 않고, 함께 온 온전한 호출은 그대로 실행하며, 다시 온전하게 부르면 실행한다.
 */
const runTool = jest.fn();
jest.mock('../task-steps', () => ({ runTool: (...a: unknown[]) => runTool(...a) }));
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({}),
}));
const request = jest.fn();
jest.mock('../../task-sandbox/approval-gate', () => ({
    requiresApproval: (_p: unknown, name: string) => name === 'web_fetch',
    getApprovalRegistry: () => ({ request: (...a: unknown[]) => request(...a), isAutoApprove: () => false, autoApproves: () => false }),
}));

import { runSubagent, type SubagentResumeState } from '../subagent';
import { AgentTaskParked } from '../types';
import type { ChatMessage, ToolCall } from '../../../llm/types';

const call = (id: string, name: string, query = id): ToolCall => ({ type: 'function', id, function: { name, arguments: { q: query } } });
const broken = (id: string, name: string): ToolCall => ({ type: 'function', id, function: { name, arguments: {} }, argumentsInvalid: true });
const tools = ['web_search', 'web_fetch'].map((name) => ({ type: 'function', function: { name, description: '', parameters: {} } }));

/** 모델이 차례로 부른 도구 호출로 하위 에이전트를 돌린다. 목록이 끝나면 '끝' 이라고 답한다. */
async function run(turns: ToolCall[][], park?: unknown) {
    const sent: ChatMessage[][] = [];
    const chat = jest.fn(async (messages: ChatMessage[]) => {
        sent.push(JSON.parse(JSON.stringify(messages)) as ChatMessage[]);
        const calls = turns[sent.length - 1];
        return { content: calls ? '' : '끝', metrics: {}, ...(calls && { tool_calls: calls }) };
    });
    const outcomes: string[][] = [];
    const out = await runSubagent({
        client: { requestTimeout: 1000, derive: () => ({ chat }) }, personaPrompt: 'persona', subgoal: '하위 목표', tools, userCtx: { userId: 'u1' }, taskId: 't1',
        sandboxCfg: { approvalPolicy: 'all', approvalTimeoutMs: 60_000 }, onToolOutcome: (name: string, outcome: string) => { outcomes.push([name, outcome]); }, ...(park ? { park } : {}),
    } as never);
    return { out, sent, outcomes };
}
/** 도구에 넘어간 [이름, 인자] */
const executed = () => runTool.mock.calls.map((c) => [c[1], c[2]]);
const results = (messages: ChatMessage[]) => messages.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.content]);
const TOLD = expect.stringMatching(/^Error/);

beforeEach(() => {
    jest.clearAllMocks();
    runTool.mockResolvedValue('결과');
    request.mockResolvedValue({ decision: 'approved', waitedMs: 0 });
});

describe('runSubagent — 인자가 깨진 도구 호출', () => {
    it('빈 인자로 실행하지 않고 모델에게 돌려주며, 다시 온전하게 부르면 실행한다', async () => {
        const { out, sent, outcomes } = await run([[broken('c1', 'web_search')], [call('c2', 'web_search')]]);
        expect(executed()).toEqual([['web_search', { q: 'c2' }]]);
        expect(results(sent[1])).toEqual([['c1', TOLD]]);
        expect(outcomes).toEqual([['web_search', 'error'], ['web_search', 'ok']]);
        expect(out).toBe('끝');
    });

    it('승인이 필요한 도구라도 승인을 묻지 않는다', async () => {
        await run([[broken('c1', 'web_fetch')]]);
        expect(request).not.toHaveBeenCalled();
        expect(executed()).toEqual([]);
    });

    it('함께 온 온전한 호출은 실행하고, 결과는 부른 순서대로 붙는다', async () => {
        const { sent } = await run([[call('c1', 'web_search'), broken('c2', 'web_search'), call('c3', 'web_fetch')]]);
        expect(executed()).toEqual([['web_search', { q: 'c1' }], ['web_fetch', { q: 'c3' }]]);
        expect(results(sent[1])).toEqual([['c1', '결과'], ['c2', TOLD], ['c3', '결과']]);
    });

    it('받지 않은 도구는 깨졌어도 종전대로 거절로 센다', async () => {
        const { outcomes } = await run([[broken('c1', 'srv::create_item')]]);
        expect(executed()).toEqual([]);
        expect(outcomes).toEqual([['srv::create_item', 'denied']]);
    });

    it('승인을 기다리며 주차했다가 이어가도 깨진 호출은 실행하지 않는다', async () => {
        request.mockResolvedValueOnce({ decision: 'rejected', reason: 'parked', waitedMs: 1 });
        let saved: SubagentResumeState | undefined;
        const save = async (s: SubagentResumeState) => { saved = JSON.parse(JSON.stringify(s)) as SubagentResumeState; };
        await expect(run([[call('c1', 'web_fetch'), broken('c2', 'web_search')]], { save })).rejects.toBeInstanceOf(AgentTaskParked);
        expect(executed()).toEqual([]);

        const { sent } = await run([], { restored: saved, save });
        expect(executed()).toEqual([['web_fetch', { q: 'c1' }]]);
        expect(results(sent[0])).toEqual([['c1', '결과'], ['c2', TOLD]]);
    });
});
