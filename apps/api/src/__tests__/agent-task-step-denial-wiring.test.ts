/**
 * 작업 스텝 거절 표지의 서비스 연결(2026-12-19) — 도구 결과의 denial(거절한 자리가 실은 구조) → 실제 runTool → 턴 실행 →
 * 스텝 저장(denial 칸)과 진행 알림(agent_task_progress.step.denial). 글이 거절처럼 보이는 외부 403 은 둘 다 비어 있다.
 * 판정 규칙은 agent-task/__tests__/task-steps-denial·turn-executor-step-denial 이 본다 — 여기는 이어진 길만 본다.
 */
const mockChat = jest.fn();
jest.mock('../llm', () => {
    const client: Record<string, unknown> = { chat: mockChat };
    client.derive = jest.fn(() => client);
    return { createClient: jest.fn(() => client) };
});
jest.mock('../config/model-roles', () => ({ ...jest.requireActual('../config/model-roles'), getModelForRole: () => 'test-model' }));
const emitAgentTaskProgress = jest.fn();
jest.mock('../utils/event-bus', () => ({ emitAgentTaskProgress: (...a: unknown[]) => emitAgentTaskProgress(...a) }));
jest.mock('../services/PushService', () => ({ getPushService: () => ({ sendPush: jest.fn().mockResolvedValue(undefined) }) }));
const addAgentTaskStep = jest.fn().mockResolvedValue(undefined);
jest.mock('../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getAgentTask: jest.fn().mockResolvedValue({ id: 't1', status: 'pending' }),
        updateAgentTask: jest.fn().mockResolvedValue(undefined),
        addAgentTaskStep,
        deleteAgentTaskSteps: jest.fn().mockResolvedValue(undefined),
    }),
}));
jest.mock('../services/agent-task/thinking-level-restore', () => ({
    ...jest.requireActual('../services/agent-task/thinking-level-restore'),
    persistThinkingLevel: jest.fn().mockResolvedValue(undefined),
}));
const executeTool = jest.fn();
jest.mock('../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools: jest.fn().mockResolvedValue([{ type: 'function', function: { name: 'web_search', description: '', parameters: {} } }]),
        listTools: jest.fn().mockResolvedValue([]),
        executeTool: (...a: unknown[]) => executeTool(...a),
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

process.env.TASK_SANDBOX_ENABLED = 'false';

import { AgentTaskService } from '../services/AgentTaskService';
import { startTestApprover, type TestApprover } from './utils/test-approver';

// 샌드박스 OFF + 승인 정책 all(기본) — 승인함에서 승인한다고 둔다(실행 안에서 정책이 막는 길을 본다).
let approver: TestApprover;
beforeEach(() => { approver = startTestApprover('u1'); addAgentTaskStep.mockClear(); emitAgentTaskProgress.mockClear(); mockChat.mockReset(); executeTool.mockReset(); });
afterEach(() => approver.stop());

const toolTurn = { role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'c1', function: { name: 'web_search', arguments: { query: 'x' } } }], metrics: { prompt_tokens: 5, completion_tokens: 0 } };
const say = (content: string) => ({ role: 'assistant', content, metrics: { prompt_tokens: 5, completion_tokens: 0 } });

async function runOnce(): Promise<{ step: Record<string, unknown>; progress: Record<string, unknown> }> {
    mockChat.mockImplementationOnce(async () => toolTurn as never).mockImplementation(async () => say('검색해 보았지만 결과를 얻지 못해 여기서 마칩니다.') as never);
    await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '검색해 줘', maxTurns: 3 } as never);
    const step = addAgentTaskStep.mock.calls.map(([s]) => s as Record<string, unknown>).find((s) => s.stepType === 'tool_result');
    const progress = emitAgentTaskProgress.mock.calls.map(([p]) => (p as { step?: Record<string, unknown> }).step).find((s) => s?.stepType === 'tool_result');
    if (!step || !progress) throw new Error('tool_result 스텝이 없다');
    return { step, progress };
}

describe('스텝 거절 표지 — 서비스 연결', () => {
    it('도구 결과의 정책 거절 → 스텝 denial 칸과 진행 알림 step.denial', async () => {
        executeTool.mockResolvedValue({ content: [{ type: 'text', text: '이 문맥에서는 외부로 나가는 도구를 쓸 수 없습니다' }], isError: true, denial: { kind: 'egress' } });
        const { step, progress } = await runOnce();
        expect(step).toMatchObject({ toolName: 'web_search', toolCallId: 'c1', denial: { deniedPolicy: 'egress' } });
        expect(String(step.content)).toMatch(/^Error: /);
        expect(progress).toEqual({ stepType: 'tool_result', toolName: 'web_search', preview: String(step.content).slice(0, 200), denial: { deniedPolicy: 'egress' } });
    });

    it('서킷 차단의 남은 시간 → 스텝 denial 칸과 진행 알림 step.denial 의 deniedRetryAfterMs', async () => {
        executeTool.mockResolvedValue({ content: [{ type: 'text', text: '도구가 반복 실패해 잠시 막혔습니다' }], isError: true, denial: { kind: 'circuit', retryAfterMs: 540_000 } });
        const { step, progress } = await runOnce();
        const denial = { deniedPolicy: 'circuit', deniedRetryAfterMs: 540_000 };
        expect(step).toMatchObject({ toolName: 'web_search', toolCallId: 'c1', denial });
        expect(progress).toEqual({ stepType: 'tool_result', toolName: 'web_search', preview: String(step.content).slice(0, 200), denial });
    });

    it('외부 API 의 403(글만 거절처럼 보이는 실패)은 둘 다 비어 있다', async () => {
        executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'HTTP 403 Forbidden — permission denied' }], isError: true });
        const { step, progress } = await runOnce();
        expect(step).not.toHaveProperty('denial');
        expect(progress).not.toHaveProperty('denial');
    });
});
