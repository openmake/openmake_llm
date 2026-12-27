/**
 * 끝난 작업의 코드 변경분(diff) 스텝이 앞 스텝과 번호가 겹쳐 버려지지 않는다 — 서비스 루프 수준 (2026-12-27).
 *
 * 결함: 스텝 번호는 턴 실행기·마무리가 안에서 올리며 저장하고 끝에 돌려준다. 도중에 예외로 끝나거나(취소·오류) 번호를 돌려주지 않는
 * 마무리(턴 상한)면 루프가 쥔 번호는 옛값이고, 실행 종료 정리가 그 번호로 diff 를 저장해 uq_agent_task_steps_task_step 에 걸렸다.
 *
 * 저장소는 실제 표처럼 (task_id, step_number) 가 겹치면 거절한다.
 */
type Step = { stepNumber: number; stepType: string; content?: string };
type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: Record<string, unknown> } };
const saved: Step[] = [];
const rejected: Step[] = [];
let onSaved: (s: Step) => void = () => undefined;
const addAgentTaskStep = jest.fn(async (s: Step) => {
    if (saved.some((o) => o.stepNumber === s.stepNumber)) {
        rejected.push(s);
        throw new Error('duplicate key value violates unique constraint "uq_agent_task_steps_task_step"');
    }
    saved.push(s);
    onSaved(s);
});
const getLatestAgentTaskStep = jest.fn(async (_taskId: string, stepType?: string) => {
    const last = saved.filter((s) => !stepType || s.stepType === stepType).sort((a, b) => b.stepNumber - a.stepNumber)[0];
    return last ? { step_number: last.stepNumber, content: last.content } : null;
});
const updateAgentTask = jest.fn().mockResolvedValue(undefined);
jest.mock('../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getAgentTask: jest.fn().mockResolvedValue({ id: 't1', status: 'pending' }),
        updateAgentTask, addAgentTaskStep, getLatestAgentTaskStep,
        deleteAgentTaskSteps: jest.fn().mockResolvedValue(undefined),
    }),
}));

let toolCallsPerTurn = 1;
let callId = 0;
const mockChat = jest.fn(async () => ({
    role: 'assistant', content: '', metrics: { prompt_tokens: 5, completion_tokens: 1 },
    tool_calls: Array.from({ length: toolCallsPerTurn }, (): ToolCall => {
        const id = `c${callId++}`;
        return { id, type: 'function', function: { name: 'web_search', arguments: { query: `질문 ${id}` } } };
    }),
}));
jest.mock('../llm', () => {
    const client: Record<string, unknown> = { chat: mockChat };
    client.derive = jest.fn(() => client);
    return { createClient: jest.fn(() => client) };
});
jest.mock('../config/model-roles', () => ({ ...jest.requireActual('../config/model-roles'), getModelForRole: () => 'test-model' }));
jest.mock('../utils/event-bus', () => ({ emitAgentTaskProgress: jest.fn() }));
jest.mock('../services/PushService', () => ({ getPushService: () => ({ sendPush: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools: jest.fn().mockResolvedValue([{ type: 'function', function: { name: 'web_search', description: '', parameters: {} } }]),
        listTools: jest.fn().mockResolvedValue([]),
        executeTool: jest.fn(async () => ({ content: [{ type: 'text', text: `결과 ${callId}` }] })),
        getUserToolGroups: () => [],
        normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }),
        callUserServerTool: jest.fn().mockResolvedValue(null),
        runWithUserInputContext: (_c: unknown, fn: () => unknown) => fn(),
        ensureUserToolsForTask: jest.fn().mockResolvedValue(undefined),
        releaseUserToolsForTask: jest.fn().mockResolvedValue(undefined),
        onUserLogin: jest.fn(), onUserLogout: jest.fn(), onChatStart: jest.fn(), onChatEnd: jest.fn(),
        onServerReady: jest.fn(), shutdown: jest.fn(),
    }),
}));
jest.mock('../runtime-ports/skill-runtime', () => ({
    ...jest.requireActual('../runtime-ports/skill-runtime'),
    getSkillRuntime: () => ({ buildProceduralSkillBlock: async () => '', proceduralHooks: () => undefined,
        buildManifestPrompt: jest.fn().mockResolvedValue(null),
        getActiveSkillBindings: jest.fn().mockResolvedValue([]),
        getSkillsForAgent: jest.fn().mockResolvedValue([]),
        buildSkillPrompt: jest.fn().mockResolvedValue(''),
        buildSkillPromptForIds: jest.fn().mockResolvedValue(''),
        searchActiveSkills: jest.fn().mockResolvedValue([]),
        applyCatalogToTools: async (tools: unknown) => tools,
        recordUsage: () => { /* no-op */ },
        isOfferEnabled: () => false,
    }),
}));

process.env.TASK_SANDBOX_ENABLED = 'true';
process.env.TASK_SANDBOX_DOCKER_PATH = '/nonexistent/docker'; // 실제 docker 를 부르지 않는다 — 아래에서 가로챈다
process.env.TASK_SANDBOX_CODE_DIFF_ENABLED = 'true';

import { AgentTaskService } from '../services/AgentTaskService';
import { TaskSandbox } from '../services/task-sandbox/sandbox';

const DIFF = 'diff --git a/x.py b/x.py\n+print(1)';
jest.spyOn(TaskSandbox.prototype, 'create').mockResolvedValue(undefined);
jest.spyOn(TaskSandbox.prototype, 'cleanup').mockResolvedValue(undefined);
jest.spyOn(TaskSandbox.prototype, 'exec').mockImplementation(async (command: string) => ({
    stdout: command.includes('diff --cached') ? DIFF : '', stderr: '', exitCode: 0, truncated: false, timedOut: false, durationMs: 1,
}));

const run = () => new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '파이썬 파일을 고쳐 줘', maxTurns: 2, approvalPolicy: 'none' } as never);
const lastStatus = () => updateAgentTask.mock.calls.map(([, u]) => u as { status?: string; error?: string }).filter((u) => u.status && u.status !== 'running').pop();
const diffs = () => saved.filter((s) => s.stepType === 'diff');

beforeEach(() => {
    saved.length = 0; rejected.length = 0; callId = 0; toolCallsPerTurn = 1;
    onSaved = () => undefined;
    updateAgentTask.mockClear();
});

it('턴을 다 쓴 작업 — 마무리가 남긴 diff 와 번호가 겹치지 않고, 같은 diff 를 두 번 남기지 않는다', async () => {
    await run();
    expect(lastStatus()).toMatchObject({ status: 'failed', error: 'max_turns_exhausted' });
    expect(rejected).toEqual([]);
    expect(diffs().map((s) => s.content)).toEqual([DIFF]);
});

it('도구 결과를 저장한 뒤 취소된 작업 — 정리 단계의 diff 가 마지막 스텝 다음 번호로 남는다', async () => {
    toolCallsPerTurn = 2;
    // 첫 도구의 결과가 저장된 직후 취소 — 둘째 도구 앞에서 실행기가 예외로 끝난다
    onSaved = (s) => { if (s.stepType === 'tool_result') AgentTaskService.cancel('t1'); };
    await run();
    expect(lastStatus()).toMatchObject({ status: 'cancelled' });
    expect(saved.some((s) => s.stepType === 'tool_result')).toBe(true);
    expect(rejected).toEqual([]);
    expect(diffs().map((s) => s.content)).toEqual([DIFF]);
    expect(diffs()[0].stepNumber).toBe(Math.max(...saved.map((s) => s.stepNumber)));
});
