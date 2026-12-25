/**
 * 검증이 보류한 답변의 서비스 루프 연결 — 완료 관문이 되돌려 보낸 답변을 턴 루프가 들고 있다가 턴 상한 종료에 넘긴다.
 * 관문 안의 처리(미검증 완료·표시)는 agent-task/finalize-held-answer.test.ts 가 본다.
 */
const mockChat = jest.fn();
jest.mock('../llm', () => {
    // role-client 가 client.derive({timeout}).chat(...) 로 체이닝하므로 derive 는 self 반환
    const client: Record<string, unknown> = { chat: mockChat };
    client.derive = jest.fn(() => client);
    return { createClient: jest.fn(() => client) };
});
jest.mock('../config/model-roles', () => ({
    ...jest.requireActual('../config/model-roles'),
    getModelForRole: () => 'test-model',
}));
jest.mock('../utils/event-bus', () => ({ emitAgentTaskProgress: jest.fn() }));
jest.mock('../services/PushService', () => ({ getPushService: () => ({ sendPush: jest.fn().mockResolvedValue(undefined) }) }));

const updateAgentTask = jest.fn().mockResolvedValue(undefined);
const addAgentTaskStep = jest.fn().mockResolvedValue(undefined);
jest.mock('../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getAgentTask: jest.fn().mockResolvedValue({ id: 't1', status: 'pending' }),
        updateAgentTask,
        addAgentTaskStep,
        deleteAgentTaskSteps: jest.fn().mockResolvedValue(undefined),
    }),
}));
jest.mock('../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools: jest.fn().mockResolvedValue([
            { type: 'function', function: { name: 'web_search', description: '', parameters: {} } },
        ]),
        listTools: jest.fn().mockResolvedValue([]),
        executeTool: jest.fn().mockResolvedValue({ content: [{ type: 'text', text: '결과' }] }),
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

const finalizeTask = jest.fn();
const finalizeMaxTurnsExhausted = jest.fn().mockResolvedValue(undefined);
jest.mock('../services/agent-task/finalize', () => ({
    finalizeTask: (...a: unknown[]) => finalizeTask(...a),
    finalizeMaxTurnsExhausted: (...a: unknown[]) => finalizeMaxTurnsExhausted(...a),
}));

process.env.TASK_SANDBOX_ENABLED = 'false';

import { AgentTaskService } from '../services/AgentTaskService';
import { AGENT_TASK_LIMITS } from '../config/runtime-limits';
import { startTestApprover, type TestApprover } from './utils/test-approver';

// 샌드박스 OFF + 승인 정책 all(기본) — 호스트 도구 호출마다 승인을 기다린다(#1469). 이 파일의 주제는 검증 보류 답변이라
// 사용자가 승인함에서 승인한다고 둔다(실제 ApprovalRegistry). 승인 전 대기·거절은 agent-task-max-turns 의 '승인 경계' 묶음이 본다.
let approver: TestApprover;
beforeEach(() => { approver = startTestApprover('u1'); });
afterEach(() => approver.stop());

type Held = { rawContent: string; hold?: { answer?: unknown } };
const toolTurn = { role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'c1', function: { name: 'web_search', arguments: { query: 'x' } } }], metrics: { prompt_tokens: 5, completion_tokens: 0 } };
const answer = { role: 'assistant', content: '수정을 마쳤습니다. 변경 내용은 위와 같습니다.', metrics: { prompt_tokens: 5, completion_tokens: 0 } };

describe('Agent Task — 검증이 보류한 답변', () => {
    beforeEach(() => { finalizeTask.mockReset(); finalizeMaxTurnsExhausted.mockClear(); mockChat.mockReset(); });

    it('검증 실패로 되돌려 보낸 답변을 들고 있다가 턴 상한 종료에 넘긴다', async () => {
        // 관문은 첫 답변을 검증 실패로 되돌려 보내며 들고 있게 한다(실제 관문과 같은 방식으로 hold 를 채운다).
        finalizeTask.mockImplementation(async (input: Held & { stepNumber: number }) => {
            if (input.hold) input.hold.answer = input;
            return { kind: 'verify_retry', stepNumber: input.stepNumber, nudge: '테스트가 실패했습니다. 고치세요.', gate: 'workspace_tests' };
        });
        mockChat
            .mockResolvedValueOnce(toolTurn).mockResolvedValueOnce(answer)
            .mockResolvedValue(toolTurn); // 고치려고 도구를 계속 부르다 상한에 걸린다

        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '버그를 고쳐 줘', maxTurns: 4 } as never);

        expect(finalizeMaxTurnsExhausted).toHaveBeenCalledTimes(1);
        const held = (finalizeMaxTurnsExhausted.mock.calls[0][0] as { held?: Held }).held;
        expect(held?.rawContent).toBe(answer.content);
    });

    it('되돌려 보낸 답변이 없으면 넘기지 않는다', async () => {
        mockChat.mockResolvedValue(toolTurn);
        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '버그를 고쳐 줘', maxTurns: 3 } as never);
        expect(finalizeMaxTurnsExhausted).toHaveBeenCalledTimes(1);
        expect((finalizeMaxTurnsExhausted.mock.calls[0][0] as { held?: Held }).held).toBeUndefined();
    });

    it('마무리 턴의 답이 토큰 상한을 넘겼으면 관문이 되돌려 보내지 못하게 한다 — 되돌리면 다시 부를 수 없어 답을 잃는다', async () => {
        finalizeTask.mockImplementation(async (input: { stepNumber: number }) => ({ kind: 'completed', stepNumber: input.stepNumber }));
        const retriesAt = async (tokens: number): Promise<number[]> => {
            finalizeTask.mockClear();
            mockChat.mockReset().mockResolvedValueOnce(toolTurn).mockResolvedValue({ ...answer, metrics: { prompt_tokens: tokens, completion_tokens: 0 } });
            await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '버그를 고쳐 줘', maxTurns: 2 } as never);
            expect(finalizeTask).toHaveBeenCalledTimes(1);
            return Object.values((finalizeTask.mock.calls[0][0] as { verifyRetries: Record<string, number> }).verifyRetries);
        };
        expect(await retriesAt(5)).toEqual([0, 0, 0]);
        expect(await retriesAt(AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS + 1)).toEqual([Infinity, Infinity, Infinity]);
    });

    it('마무리 턴보다 먼저 준 산출 턴이 도구와 답을 함께 내고 상한을 넘겼으면, 최종 답변으로 한 번만 관문에 보낸다', async () => {
        finalizeTask.mockImplementation(async (input: { stepNumber: number }) => ({ kind: 'completed', stepNumber: input.stepNumber }));
        const used = (ratio: number) => ({ prompt_tokens: AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * ratio, completion_tokens: 0 });
        /** 받다가 멎는 호출 — 무응답 감시가 끊으면 받은 데까지를 돌려준다 */
        const cut = async (_c: unknown, _m: unknown, _o: unknown, a: { signal: AbortSignal; onChunk: () => void }) => {
            a.onChunk();
            await new Promise((resolve) => a.signal.addEventListener('abort', resolve, { once: true }));
            return { role: 'assistant', content: '가'.repeat(AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * 0.09), aborted: true, metrics: {} };
        };
        const content = Array.from({ length: AGENT_TASK_LIMITS.FINAL_TURN_MIN_ANSWER_CHARS / 10 }, (_, i) => `${i + 1}쪽의 악보를 옮겼습니다.`).join('\n');
        const limits = [
            jest.replaceProperty(AGENT_TASK_LIMITS as { TURN_STREAM_IDLE_MS: number }, 'TURN_STREAM_IDLE_MS', 20),
            jest.replaceProperty(AGENT_TASK_LIMITS as { TURN_RETRY_BACKOFF_MS: number }, 'TURN_RETRY_BACKOFF_MS', 1),
        ];
        mockChat.mockResolvedValueOnce({ ...toolTurn, metrics: used(0.5) }).mockImplementationOnce(cut).mockImplementationOnce(cut)
            .mockResolvedValue({ ...toolTurn, content, metrics: used(0.5) });
        try {
            await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '악보를 PPTX 로 만들어 줘', maxTurns: 20 } as never);
        } finally { limits.forEach((l) => l.restore()); }
        expect(mockChat).toHaveBeenCalledTimes(4);
        expect(finalizeTask).toHaveBeenCalledTimes(1);
        expect(finalizeTask.mock.calls[0][0]).toMatchObject({ path: 'final_answer', rawContent: content, verifyRetries: { deliverable: Infinity, workspace_tests: Infinity, spreadsheet: Infinity } });
    });
});
