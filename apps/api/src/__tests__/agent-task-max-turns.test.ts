/**
 * 턴 상한 종료 처리 회귀 테스트 (2026-08-02).
 *
 * 결함: terminate(모델이 작업 종료를 선언) 경로와 **턴 상한 도달** 경로가 둘 다
 * status='completed', progress=100, checkpoint=null 로 기록됐다. 그 결과
 *   ① 문장 중간에서 끊긴 결과가 사용자에게 "완료"로 표시되고
 *   ② resumable(= checkpoint 존재 && status==='failed')이 false 가 되어 이어할 수 없었다
 * 실측(2026-08-02): 9.5K자 설계 문서 작업이 10턴·233K 토큰을 쓰고
 * "JSON이 유효한지 검증하겠습니다."에서 끊겼는데 completed 로 기록됨.
 *
 * 수정: failed(error='max_turns_exhausted') 로 기록하고 checkpoint 를 지우지 않는다.
 */
/** chat 호출 인자 기록용 — 마무리 턴에서 tools 가 실제로 비워지는지 검사한다. */
type ChatAdvanced = { tools?: unknown[] };
const chatCalls: { conversation: { role: string; content?: unknown }[]; advanced: ChatAdvanced }[] = [];

/** 매 턴 도구를 호출해 terminate 없이 상한까지 소진시킨다. 토큰량은 테스트별로 조절. */
let tokensPerTurn = 5;
/** 서버가 돌려준 캐시 적중 토큰 — undefined 는 "서버가 값을 주지 않음". */
let cachedPerTurn: number | undefined;
const mockChat = jest.fn(async (
    conversation: { role: string; content?: unknown }[],
    _model?: unknown, _opts?: unknown, advanced?: ChatAdvanced,
) => {
    chatCalls.push({ conversation: [...conversation], advanced: advanced ?? {} });
    return {
        role: 'assistant',
        content: '조사를 계속합니다',
        tool_calls: [{ type: 'function', id: 'c1', function: { name: 'web_search', arguments: { query: 'x' } } }],
        metrics: { prompt_tokens: tokensPerTurn, completion_tokens: 0, ...(cachedPerTurn !== undefined ? { cached_prompt_tokens: cachedPerTurn } : {}) },
    };
});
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
/** 재개 때 읽는 작업 행 */
let storedTask: Record<string, unknown> = { id: 't1', status: 'pending' };
jest.mock('../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getAgentTask: jest.fn(async () => storedTask),
        updateAgentTask,
        addAgentTaskStep: jest.fn().mockResolvedValue(undefined),
        deleteAgentTaskSteps: jest.fn().mockResolvedValue(undefined),
    }),
}));
const mockExecuteTool = jest.fn().mockResolvedValue({ content: [{ type: 'text', text: '결과' }] });
jest.mock('../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools: jest.fn().mockResolvedValue([
            { type: 'function', function: { name: 'web_search', description: '', parameters: {} } },
        ]),
        listTools: jest.fn().mockResolvedValue([]),
        executeTool: (...a: unknown[]) => mockExecuteTool(...a),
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
import { AGENT_TASK_LIMITS } from '../config/runtime-limits';
import { startTestApprover, type TestApprover } from './utils/test-approver';
import { getApprovalRegistry } from '../services/task-sandbox/approval-gate';

// 샌드박스 OFF + 승인 정책 all(기본) — 호스트 도구 호출마다 승인을 기다린다(#1469). 이 파일은 턴 상한이 주제라
// 사용자가 승인함에서 승인한다고 두고(실제 ApprovalRegistry), 승인 전 대기는 아래 '승인 경계' 묶음이 확인한다.
let approver: TestApprover;
beforeEach(() => { approver = startTestApprover('u1'); });
afterEach(() => approver.stop());

describe('Agent Task — 턴 상한 종료', () => {
    beforeEach(() => {
        updateAgentTask.mockClear(); mockChat.mockClear();
        chatCalls.length = 0; tokensPerTurn = 5;
    });

    it('상한 소진은 completed 가 아니라 failed(max_turns_exhausted) 로 기록한다', async () => {
        await new AgentTaskService().execute({
            taskId: 't1', userId: 'u1', goal: '끝나지 않는 작업', maxTurns: 2,
        } as never);

        const terminal = updateAgentTask.mock.calls
            .map(([, u]) => u as { status?: string; error?: string })
            .filter(u => u.status === 'completed' || u.status === 'failed')
            .pop();

        expect(terminal?.status).toBe('failed');
        expect(terminal?.error).toBe('max_turns_exhausted');
    });

    it('checkpoint 를 지우지 않아 이어하기가 가능하다', async () => {
        await new AgentTaskService().execute({
            taskId: 't1', userId: 'u1', goal: '끝나지 않는 작업', maxTurns: 2,
        } as never);

        // resumable = (checkpoint 존재 && status==='failed') 이므로 terminal 업데이트가
        // checkpoint 를 null 로 덮어쓰면 재개가 막힌다.
        const terminal = updateAgentTask.mock.calls
            .map(([, u]) => u as { status?: string; checkpoint?: unknown })
            .filter(u => u.status === 'failed')
            .pop();

        expect(terminal).toBeDefined();
        expect(terminal).not.toHaveProperty('checkpoint', null);
    });
});

/**
 * 마무리 턴 강제 (2026-08-03).
 *
 * 자원 상한에서 그냥 끊으면 산출물을 이미 만든 작업도 사족에서 절단된다 — 30일 실측에서
 * 예약 리포트 20/20 턴 3건 중 2건이 리포트 파일(35KB·37KB)을 정상 생성한 뒤
 * "Let me verify the file exists" 같은 사족에서 끊겨 result 가 35~96자였다.
 * 마지막 턴은 도구를 빼고 마무리 지시를 주어 종합 답변을 받아낸다.
 *
 * ⚠️ tools 는 **생략**해야 하며 빈 배열을 보내선 안 된다 — 업스트림이 400 으로 거절한다
 * (라이브 실측: "`tools` must not be an empty array... or omit the field entirely").
 * 그 생략은 LLMClient.chat 이 length 로 판정해 처리하므로, 여기서는 호출부가 빈 목록을
 * 넘기는 것까지만 검증한다.
 */
describe('Agent Task — 마무리 턴 강제', () => {
    beforeEach(() => {
        updateAgentTask.mockClear(); mockChat.mockClear();
        chatCalls.length = 0; tokensPerTurn = 5;
    });

    it('마지막 턴에는 도구를 제거하고 마무리 지시를 주입한다', async () => {
        await new AgentTaskService().execute({
            taskId: 't1', userId: 'u1', goal: '끝나지 않는 작업', maxTurns: 3,
        } as never);

        expect(chatCalls.length).toBe(3);
        // 마지막 턴만 도구 없음 — 그 전 턴들은 도구를 그대로 받는다(조기 차단 아님).
        expect(chatCalls[0].advanced.tools?.length).toBeGreaterThan(0);
        expect(chatCalls[2].advanced.tools).toHaveLength(0);

        const lastUserMsg = [...chatCalls[2].conversation].reverse().find((m) => m.role === 'user');
        expect(String(lastUserMsg?.content)).toContain('이번 턴이 마지막입니다');
    });

    it('maxTurns=1 이면 마무리 턴으로 전환하지 않는다(도구를 한 번은 쓸 수 있어야 한다)', async () => {
        await new AgentTaskService().execute({
            taskId: 't1', userId: 'u1', goal: '한 턴짜리 작업', maxTurns: 1,
        } as never);

        expect(chatCalls).toHaveLength(1);
        expect(chatCalls[0].advanced.tools?.length).toBeGreaterThan(0);
    });

    it('토큰 예산 소프트 임계를 넘으면 남은 턴이 있어도 마무리 턴으로 전환한다', async () => {
        // 1턴만에 소프트 임계(하드 상한 × TOKEN_SOFT_RATIO)를 넘기도록.
        tokensPerTurn = Math.ceil(
            AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * AGENT_TASK_LIMITS.TOKEN_SOFT_RATIO,
        ) + 1;

        await new AgentTaskService().execute({
            taskId: 't1', userId: 'u1', goal: '토큰을 많이 쓰는 작업', maxTurns: 5,
        } as never);

        // 턴 0 은 아직 누적 0 이라 도구 보유, 턴 1 은 임계 초과라 도구 제거.
        expect(chatCalls[0].advanced.tools?.length).toBeGreaterThan(0);
        expect(chatCalls[1].advanced.tools).toHaveLength(0);
        const nudge = [...chatCalls[1].conversation].reverse().find((m) => m.role === 'user');
        expect(String(nudge?.content)).toContain('토큰 예산이 거의 소진');
    });
});

describe('Agent Task — 누적 토큰 영속', () => {
    beforeEach(() => {
        updateAgentTask.mockClear(); mockChat.mockClear();
        chatCalls.length = 0; tokensPerTurn = 5;
    });

    it('종료 때만이 아니라 턴 진행 갱신에도 실린다 — 주차·중단 뒤 재개가 이어서 센다', async () => {
        await new AgentTaskService().execute({
            taskId: 't1', userId: 'u1', goal: '끝나지 않는 작업', maxTurns: 3,
        } as never);

        // 두 번째 턴 시작 갱신(currentTurn=2)은 종료 전이인데도 첫 턴의 토큰을 담고 있어야 한다.
        const turn2 = updateAgentTask.mock.calls
            .map(([, u]) => u as { currentTurn?: number; status?: string; totalTokens?: number })
            .find(u => u.currentTurn === 2 && u.status === undefined);

        expect(turn2).toBeDefined();
        expect(turn2?.totalTokens).toBe(tokensPerTurn);
    });
});

describe('Agent Task — 끊긴 시도의 토큰', () => {
    const cutTokens = Math.ceil(AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * 0.4);
    /** 받다가 멎는 호출 — 무응답 감시가 끊으면 받은 데까지를 돌려준다(진짜 클라이언트와 같은 모양) */
    const stallAt = (tokens: number) => async (_c: unknown, _m?: unknown, _o?: unknown, a?: unknown): Promise<never> => {
        const { signal, onChunk } = a as { signal: AbortSignal; onChunk: () => void };
        onChunk();
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        return { role: 'assistant', content: '가'.repeat(tokens), aborted: true, metrics: {} } as never;
    };
    const stall = stallAt(cutTokens);
    const finished = (): { status?: string; error?: string; totalTokens?: number } | undefined => updateAgentTask.mock.calls
        .map(([, u]) => u as { status?: string; error?: string; totalTokens?: number }).filter((u) => u.status === 'completed' || u.status === 'failed').pop();
    const usual = mockChat.getMockImplementation();
    let limits: { restore: () => void }[] = [];
    beforeEach(() => {
        updateAgentTask.mockClear(); mockChat.mockReset();
        limits = [
            jest.replaceProperty(AGENT_TASK_LIMITS as { TURN_STREAM_IDLE_MS: number }, 'TURN_STREAM_IDLE_MS', 20),
            jest.replaceProperty(AGENT_TASK_LIMITS as { TURN_RETRY_BACKOFF_MS: number }, 'TURN_RETRY_BACKOFF_MS', 1),
        ];
    });
    afterEach(() => { limits.forEach((l) => l.restore()); mockChat.mockReset().mockImplementation(usual!); });

    it('작업의 누적 토큰에 든다', async () => {
        mockChat.mockImplementationOnce(stall).mockImplementation(async () => ({ role: 'assistant', content: '끝', metrics: { prompt_tokens: 5, completion_tokens: 0 } }) as never);
        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '한 턴 작업', maxTurns: 2 } as never);
        expect(finished()?.status).toBe('completed');
        expect(finished()?.totalTokens).toBeGreaterThan(cutTokens);
    });

    it('캐시 적중분 때문에 실제 누적만 상한보다 큰 작업은 한 번 끊겨도 이어서 묻는다', async () => {
        const used = { prompt_tokens: AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * 1.2, cached_prompt_tokens: AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * 1.15, completion_tokens: 0 };
        const search = [{ type: 'function', id: 'c1', function: { name: 'web_search', arguments: { query: 'x' } } }];
        mockChat.mockImplementationOnce(async () => ({ role: 'assistant', content: '', tool_calls: search, metrics: used }) as never)
            .mockImplementationOnce(async (...a) => ({ ...(await stall(...a) as object), content: '앞부분' }) as never)
            .mockImplementation(async () => ({ role: 'assistant', content: '끝', metrics: { prompt_tokens: 5, completion_tokens: 0 } }) as never);
        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '조사 작업', maxTurns: 4 } as never);
        expect(finished()?.status).toBe('completed');
        expect(finished()?.totalTokens).toBeGreaterThan(used.prompt_tokens);
    });

    /** 이 호출에 준 도구의 수 — 마무리 턴은 도구를 주지 않는다 */
    const toolsAt = (call: number): number => ((mockChat.mock.calls[call] as unknown[])[3] as { tools?: unknown[] }).tools?.length ?? 0;

    it.each([1, 3])('거듭 끊겨 마무리 기준에 닿으면 다시 묻지 않고 마무리 턴에서 답을 받는다 — 상한 %i턴', async (maxTurns) => {
        mockChat.mockImplementationOnce(stall).mockImplementationOnce(stall)
            .mockImplementation(async () => ({ role: 'assistant', content: '<artifact type="document" title="보고">지금까지의 결과</artifact>', metrics: { prompt_tokens: 5, completion_tokens: 0 } }) as never);
        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '한 턴 작업', maxTurns } as never);
        expect(finished()).toMatchObject({ status: 'completed' });
        expect([toolsAt(0) > 0, toolsAt(1) > 0, toolsAt(2)]).toEqual([true, true, 0]);
        expect(mockChat.mock.calls.map((_c, i) => toolsAt(i)).filter(Boolean)).toHaveLength(2);
    });

    it('거듭 끊겨 마무리 기준을 넘었어도 여유가 있으면, 산출 안내를 하고 도구를 쓸 턴을 한 번 준다', async () => {
        const small = stallAt(Math.ceil(AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * 0.11));
        const search = { type: 'function', id: 'c1', function: { name: 'web_search', arguments: { query: 'x' } } };
        mockChat.mockImplementationOnce(small).mockImplementationOnce(small)
            .mockImplementationOnce(async () => ({ role: 'assistant', content: '파일부터', tool_calls: [search], metrics: { prompt_tokens: 5, completion_tokens: 0 } }) as never)
            .mockImplementation(async () => ({ role: 'assistant', content: '<artifact type="document" title="보고">지금까지의 결과</artifact>', metrics: { prompt_tokens: 5, completion_tokens: 0 } }) as never);
        storedTask = { id: 't1', status: 'failed', total_tokens: AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS / 2 };
        try {
            await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '악보를 PPTX 로 만들어 줘', maxTurns: 20,
                resume: { fromTurn: 2, conversation: [{ role: 'system', content: 's' }, { role: 'user', content: 'g' }] } } as never);
        } finally { storedTask = { id: 't1', status: 'pending' }; }
        expect(finished()).toMatchObject({ status: 'completed' });
        // 두 번 끊김 → 안내하고 도구를 쓰는 턴 → 마무리 턴
        expect([0, 1, 2, 3].map((i) => toolsAt(i) > 0)).toEqual([true, true, true, false]);
        const told = updateAgentTask.mock.calls.map(([, u]) => (u as { checkpoint?: { deliverFirstTold?: string } }).checkpoint?.deliverFirstTold).filter(Boolean);
        expect(told[0]).toBe('t1');
    });

    describe('마무리 턴보다 먼저 준 산출 턴이 상한을 넘겨도', () => {
        const search = { type: 'function', id: 'c1', function: { name: 'web_search', arguments: { query: 'x' } } };
        const answer = Array.from({ length: AGENT_TASK_LIMITS.FINAL_TURN_MIN_ANSWER_CHARS / 10 }, (_, i) => `${i + 1}쪽의 악보를 옮겼습니다.`).join('\n');
        /** 두 번 끊겨 산출 턴을 받은 뒤, 그 턴이 돌려줄 것 — 남은 예산을 넘겨 쓴다 */
        const overspend = async (turn: Record<string, unknown>): Promise<void> => {
            const small = stallAt(Math.ceil(AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * 0.11));
            mockChat.mockImplementationOnce(small).mockImplementationOnce(small)
                .mockImplementation(async () => ({ role: 'assistant', content: '', metrics: { prompt_tokens: AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS / 2, completion_tokens: 0 }, ...turn }) as never);
            storedTask = { id: 't1', status: 'failed', total_tokens: AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS / 2 };
            mockExecuteTool.mockClear();
            try {
                await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '악보를 PPTX 로 만들어 줘', maxTurns: 20,
                    resume: { fromTurn: 2, conversation: [{ role: 'system', content: 's' }, { role: 'user', content: 'g' }] } } as never);
            } finally { storedTask = { id: 't1', status: 'pending' }; }
            // 상한을 넘겼으니 작업의 턴을 더 부르지 않는다(완료 관문의 판정은 도구 없이 한 번 부를 수 있다)
            expect(mockChat.mock.calls.filter((_c, i) => toolsAt(i) > 0)).toHaveLength(3);
        };

        it('받은 답으로 끝낸다', async () => {
            await overspend({ content: answer });
            expect(finished()).toMatchObject({ status: 'completed' });
        });

        it('더 하겠다고 예고한 글이어도 재촉하지 않는다 — 재촉하면 다시 부를 수 없어 답을 잃는다', async () => {
            await overspend({ content: '이제 파일을 만들겠습니다.' });
            expect(finished()?.error).not.toBe('token_limit');
        });

        it('도구를 함께 불렀으면 실행하고, 본문이 충분하면 그것으로 끝낸다', async () => {
            await overspend({ content: answer, tool_calls: [search] });
            expect(mockExecuteTool).toHaveBeenCalledTimes(1);
            expect(finished()).toMatchObject({ status: 'completed' });
        });

        it('도구만 불렀으면 실행하고 이어할 수 있게 저장한 뒤 토큰 상한으로 끝낸다', async () => {
            await overspend({ content: '파일부터', tool_calls: [search] });
            expect(mockExecuteTool).toHaveBeenCalledTimes(1);
            expect(finished()).toMatchObject({ status: 'failed', error: 'token_limit' });
            const saved = updateAgentTask.mock.calls.map(([, u]) => (u as { checkpoint?: { conversation?: { role: string }[] } }).checkpoint?.conversation).filter(Boolean).pop();
            expect(saved?.at(-1)?.role).toBe('tool');
        });
    });

    describe('마무리 턴이 상한을 넘겨도', () => {
        const used = (tokens: number) => ({ prompt_tokens: tokens, completion_tokens: 0 });
        const report = '<artifact type="document" title="보고">지금까지의 결과</artifact>';
        /** 두 번 끊겨 마무리 턴으로 넘어간 뒤, 마무리 턴이 돌려줄 것 */
        const finish = async (last: Record<string, unknown>): Promise<void> => {
            mockChat.mockImplementationOnce(stall).mockImplementationOnce(stall).mockImplementation(async () => ({ role: 'assistant', content: '', ...last }) as never);
            await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '한 턴 작업', maxTurns: 5 } as never);
        };

        it('받은 답은 버리지 않고 완료한다', async () => {
            await finish({ content: report, metrics: used(AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS / 2) });
            expect(finished()).toMatchObject({ status: 'completed' });
            expect(finished()!.totalTokens).toBeGreaterThan(AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS);
        });

        it('산출물 없이 글만 있는 첫 응답도 재촉하지 않고 받는다', async () => {
            await finish({ content: '지금까지 읽은 악보는 두 쪽입니다.', metrics: used(AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS / 2) });
            expect(finished()).toMatchObject({ status: 'completed' });
        });

        it('쓸 답이 없으면 더 부르지 않고 토큰 상한으로 끝낸다', async () => {
            await finish({ content: '', metrics: used(AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS / 2) });
            expect(finished()).toMatchObject({ status: 'failed', error: 'token_limit' });
            expect(mockChat).toHaveBeenCalledTimes(3);
        });

        it('실제 누적의 상한을 넘었으면 멈춘다', async () => {
            await finish({ content: report, metrics: used(AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * AGENT_TASK_LIMITS.ACTUAL_TOKEN_CEILING_RATIO) });
            expect(finished()).toMatchObject({ status: 'failed', error: 'token_limit' });
        });
    });

    it('마무리 턴을 꺼 두었으면 상한까지 다시 묻고, 넘으면 재시도가 남았어도 멈춘다', async () => {
        limits.push(jest.replaceProperty(AGENT_TASK_LIMITS as { FINAL_TURN_NUDGE_ENABLED: boolean }, 'FINAL_TURN_NUDGE_ENABLED', false));
        mockChat.mockImplementation(stall);
        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '한 턴 작업', maxTurns: 2 } as never);
        expect(finished()).toMatchObject({ status: 'failed', error: 'token_limit' });
        expect(mockChat).toHaveBeenCalledTimes(3);
    });
});

describe('Agent Task — 캐시 적중 토큰 영속', () => {
    type Update = { currentTurn?: number; status?: string; cachedPromptTokens?: number; cacheReportedPromptTokens?: number };
    const turn2 = (): Update | undefined => updateAgentTask.mock.calls
        .map(([, u]) => u as Update).find(u => u.currentTurn === 2 && u.status === undefined);
    beforeEach(() => {
        updateAgentTask.mockClear(); mockChat.mockClear();
        chatCalls.length = 0; tokensPerTurn = 100; cachedPerTurn = undefined;
    });
    afterAll(() => { cachedPerTurn = undefined; });

    it('서버가 준 적중 토큰을 턴 진행 갱신에 누적해 싣는다', async () => {
        cachedPerTurn = 60;
        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '끝나지 않는 작업', maxTurns: 3 } as never);
        expect(turn2()).toMatchObject({ cachedPromptTokens: 60, cacheReportedPromptTokens: 100 });
    });

    it('서버가 값을 주지 않으면 아무것도 싣지 않는다(0 으로 꾸미지 않는다)', async () => {
        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '끝나지 않는 작업', maxTurns: 3 } as never);
        expect(turn2()).toBeDefined();
        expect(turn2()).not.toHaveProperty('cachedPromptTokens');
        expect(turn2()).not.toHaveProperty('cacheReportedPromptTokens');
    });
});

describe('Agent Task — 캐시 적중 입력을 낮게 세는 토큰 예산', () => {
    const { MAX_SEARCH_CALLS } = AGENT_TASK_LIMITS;
    const realChat = mockChat.getMockImplementation()!;
    /** 매 턴 다른 도구 호출을 해 반복 가드에 걸리지 않게 한다 */
    const run = async (maxTurns: number, extra: Record<string, unknown> = {}): Promise<void> => {
        let n = 0;
        mockChat.mockImplementation(async (...a) => {
            const r = await realChat(...a);
            r.tool_calls[0].function.arguments = { query: `x${n++}` };
            return { ...r, content: `조사 ${n}` };
        });
        mockExecuteTool.mockImplementation(async () => ({ content: [{ type: 'text', text: `결과 ${n}` }] }));
        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '악보를 PPTX 로 만들어 줘', maxTurns, ...extra } as never);
    };
    const toolTurns = (): number => chatCalls.filter((c) => c.conversation[0]?.role === 'system' && (c.advanced.tools?.length ?? 0) > 0).length;
    const hears = (i: number, text: string): number => chatCalls[i].conversation.filter((m) => m.role === 'user' && String(m.content).includes(text)).length;

    beforeEach(() => {
        updateAgentTask.mockClear(); mockChat.mockClear(); chatCalls.length = 0;
        Object.assign(AGENT_TASK_LIMITS, { MAX_SEARCH_CALLS: 1000 });
    });
    afterAll(() => {
        cachedPerTurn = undefined; storedTask = { id: 't1', status: 'pending' }; mockChat.mockImplementation(realChat);
        mockExecuteTool.mockResolvedValue({ content: [{ type: 'text', text: '결과' }] });
        Object.assign(AGENT_TASK_LIMITS, { MAX_SEARCH_CALLS });
    });

    it('적중 수를 알려 주면 턴 상한까지 도구를 쓰고, 저장하는 토큰 수는 실제 그대로다', async () => {
        tokensPerTurn = 44_000; cachedPerTurn = 36_000; // 운영에서 끝난 실행의 턴당 평균
        await run(32);
        expect(toolTurns()).toBe(31);
        // 산출 턴 안내는 그보다 먼저, 도구가 있는 턴에 한 번
        expect([hears(17, '산출물 파일이 아직 없다면'), hears(18, '산출물 파일이 아직 없다면'), hears(30, '산출물 파일이 아직 없다면')]).toEqual([0, 1, 1]);
        expect(chatCalls[18].advanced.tools!.length).toBeGreaterThan(0);
        const saved = updateAgentTask.mock.calls.map(([, u]) => u as { totalTokens?: number }).filter((u) => u.totalTokens !== undefined).pop();
        expect(saved!.totalTokens).toBe(chatCalls.length * 44_000);
    });

    it('알려 주지 않으면 종전처럼 전액을 세어 토큰 예산에서 마무리한다', async () => {
        tokensPerTurn = 44_000; cachedPerTurn = undefined;
        await run(32);
        expect(toolTurns()).toBe(16); // 16턴 × 44,000 = 704,000 ≥ 700,000
        expect(hears(16, '토큰 예산이 거의 소진')).toBe(1);
    });

    it('입력이 모두 적중이면 종전 상한을 넘겨 턴 상한까지 간다', async () => {
        tokensPerTurn = 200_000; cachedPerTurn = 200_000;
        await run(8);
        expect(toolTurns()).toBe(7); // 전액이면 4턴(800,000)에서 마무리한다
    });

    it('입력이 모두 적중이어도 실제 누적이 둘째 상한에 가까워지면 마무리한다', async () => {
        tokensPerTurn = 200_000; cachedPerTurn = 200_000;
        await run(32);
        expect(toolTurns()).toBe(11); // 11턴 × 200,000 = 2,200,000 ≥ 3,000,000 × 0.7
        expect(hears(11, '토큰 예산이 거의 소진')).toBe(1);
    });

    it('한 호출로 둘째 상한을 넘으면 그 자리에서 끊는다', async () => {
        tokensPerTurn = 3_000_001; cachedPerTurn = 3_000_001;
        await run(32);
        expect(chatCalls).toHaveLength(1);
        expect(updateAgentTask.mock.calls.map(([, u]) => u as { status?: string })).toContainEqual(expect.objectContaining({ status: 'failed' }));
    });

    it('재개하면 저장된 누적과 적중분에서 이어 센다', async () => {
        const conversation = [{ role: 'system', content: 's' }, { role: 'user', content: 'g' }];
        tokensPerTurn = 44_000; cachedPerTurn = 36_000;
        storedTask = { id: 't1', status: 'failed', total_tokens: 900_000, cached_prompt_tokens: 800_000, cache_reported_prompt_tokens: 850_000 };
        await run(20, { resume: { fromTurn: 15, conversation } });
        expect(toolTurns()).toBe(4); // 900,000 을 전액으로 세면 첫 턴이 곧 마무리 턴이다

        chatCalls.length = 0;
        storedTask = { ...storedTask, total_tokens: 2_100_000, cached_prompt_tokens: 2_000_000, cache_reported_prompt_tokens: 2_050_000 };
        await run(20, { resume: { fromTurn: 15, conversation } });
        expect(toolTurns()).toBe(0); // 둘째 상한도 통산이다
    });

    it('산출 안내는 안내한 대화가 저장된 경우에만 재개에서 되풀이하지 않는다', async () => {
        const conversation = [{ role: 'system', content: 's' }, { role: 'user', content: 'g' }];
        const saved = (): Record<string, unknown>[] => updateAgentTask.mock.calls.map(([, u]) => (u as { checkpoint?: Record<string, unknown> }).checkpoint).filter((c): c is Record<string, unknown> => !!c);
        const resume = async (checkpoint: Record<string, unknown>): Promise<number> => {
            chatCalls.length = 0; updateAgentTask.mockClear();
            storedTask = { id: 't1', status: 'failed', total_tokens: 560_000, checkpoint };
            await run(20, { resume: { fromTurn: 15, conversation: [...conversation] } });
            return hears(0, '산출물 파일이 아직 없다면');
        };
        tokensPerTurn = 10_000; cachedPerTurn = undefined;
        // 안내한 턴이 저장되기 전에 끊겼다 — 단계 기록만 남고 체크포인트에는 표시가 없다
        expect(await resume({ conversation, completedTurn: 14 })).toBe(1);
        const last = saved().pop()!;
        expect(last.deliverFirstTold).toBe('t1');
        // 그 체크포인트에서 압축으로 안내가 빠진 채 재개한다
        expect(await resume({ ...last, conversation })).toBe(0);
    });

    it('적중이 아닌 입력은 그대로 세므로, 새 입력이 많은 작업은 여전히 토큰 상한에서 끝난다', async () => {
        tokensPerTurn = 300_000; cachedPerTurn = 100_000;
        await run(32);
        expect(toolTurns()).toBe(4); // 턴마다 210,000 으로 센다 — 전액이면 3턴, 적중분을 빼면 4턴
    });
});

describe('Agent Task — 비용 원장 귀속', () => {
    it('턴 호출은 작업 id 를 원장 귀속 컨텍스트로 싣는다 — 작업 단위로 비용을 모을 수 있게', async () => {
        const { createClient } = jest.requireMock('../llm') as { createClient: () => { derive: jest.Mock } };
        const derive = createClient().derive;
        derive.mockClear();

        await new AgentTaskService().execute({
            taskId: 't1', userId: 'u1', goal: '끝나지 않는 작업', maxTurns: 2,
        } as never);

        expect(derive).toHaveBeenCalledWith(expect.objectContaining({
            costContext: { feature: 'agent_task', sessionId: 't1' },
        }));
    });

    it('턴 호출은 비용 귀속 문맥 안에서 돈다 — 외부 모델 사용분도 같은 작업 id 로 묶인다', async () => {
        const { getCostSessionId } = jest.requireActual('../utils/cost-attribution-context') as typeof import('../utils/cost-attribution-context');
        const seen: Array<string | undefined> = [];
        mockChat.mockImplementationOnce(async () => {
            seen.push(getCostSessionId());
            return { role: 'assistant', content: '끝', metrics: { prompt_tokens: 1, completion_tokens: 0 } } as never;
        });

        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '한 턴 작업', maxTurns: 2 } as never);

        expect(seen).toEqual(['t1']);
    });
});

describe('Agent Task — 빈 응답 되묻기', () => {
    beforeEach(() => {
        updateAgentTask.mockClear(); mockChat.mockClear();
        chatCalls.length = 0; tokensPerTurn = 5;
    });

    const empty = { role: 'assistant', content: '', metrics: { prompt_tokens: 5, completion_tokens: 0 } };

    it('본문도 도구 호출도 없는 응답은 최종 답변으로 받지 않고 되물은 뒤 다음 턴으로 간다', async () => {
        const record = (conversation: { role: string; content?: unknown }[], advanced?: ChatAdvanced) => { chatCalls.push({ conversation: [...conversation], advanced: advanced ?? {} }); };
        mockChat
            .mockImplementationOnce(async (c, _m, _o, a) => { record(c, a); return { role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'c1', function: { name: 'web_search', arguments: { query: 'x' } } }], metrics: { prompt_tokens: 5, completion_tokens: 0 } }; })
            .mockImplementationOnce(async (c, _m, _o, a) => { record(c, a); return empty as never; });

        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '조사해서 알려 줘', maxTurns: 6 } as never);

        // 세 번째 호출(되물은 뒤)의 대화에 빈 응답 자리와 되묻는 안내가 들어 있다.
        expect(chatCalls.length).toBeGreaterThanOrEqual(3);
        const third = chatCalls[2].conversation;
        expect(third.some((m) => m.role === 'assistant' && m.content === '(빈 응답)')).toBe(true);
        expect(String(third[third.length - 1].content)).toContain('응답이 비어 있었습니다');
    });

    it('되묻기 상한을 넘으면 더 묻지 않는다(무한 되묻기 방지)', async () => {
        mockChat.mockImplementation(async (c: { role: string; content?: unknown }[], _m?: unknown, _o?: unknown, a?: ChatAdvanced) => {
            chatCalls.push({ conversation: [...c], advanced: a ?? {} });
            return empty as never;
        });
        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '조사해서 알려 줘', maxTurns: 10 } as never);
        const nudges = chatCalls[chatCalls.length - 1].conversation.filter((m) => String(m.content).includes('응답이 비어 있었습니다')).length;
        expect(nudges).toBeLessThanOrEqual(AGENT_TASK_LIMITS.EMPTY_RESPONSE_MAX_RETRIES);
        expect(chatCalls.length).toBeLessThan(10);
    });
});

describe('Agent Task — stuck 안내의 자리', () => {
    beforeEach(() => {
        updateAgentTask.mockClear(); mockChat.mockClear();
        chatCalls.length = 0; tokensPerTurn = 5;
    });

    it('같은 도구 호출이 되풀이될 때 안내를 도구 호출과 그 결과 사이에 넣지 않는다 — 결과 뒤에 넣는다', async () => {
        mockChat.mockImplementation(async (c: { role: string; content?: unknown }[], _m?: unknown, _o?: unknown, a?: ChatAdvanced) => {
            chatCalls.push({ conversation: [...c], advanced: a ?? {} });
            return { role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'same', function: { name: 'web_search', arguments: { query: 'x' } } }], metrics: { prompt_tokens: 5, completion_tokens: 0 } } as never;
        });
        await new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '조사해서 알려 줘', maxTurns: 6 } as never);

        const last = chatCalls[chatCalls.length - 1].conversation as { role: string; content?: unknown; tool_calls?: unknown[] }[];
        const nudgeAt = last.findIndex((m) => m.role === 'user' && String(m.content).includes('같은 시도를 반복하고 있습니다'));
        expect(nudgeAt).toBeGreaterThan(0);
        // 도구 호출을 담은 assistant 바로 뒤에는 언제나 tool 결과가 온다.
        last.forEach((m, i) => {
            if (m.role === 'assistant' && m.tool_calls?.length) expect(last[i + 1]?.role).toBe('tool');
        });
        expect(last[nudgeAt - 1].role).toBe('tool');
    });
});

describe('Agent Task — 승인 경계(샌드박스 OFF, 정책 all, #1469)', () => {
    beforeEach(() => {
        approver.stop(); // 이 묶음은 사람이 아직 승인하지 않은 상태를 본다
        updateAgentTask.mockClear(); mockChat.mockClear(); mockExecuteTool.mockClear();
        chatCalls.length = 0; tokensPerTurn = 5; cachedPerTurn = undefined;
    });
    const firstPending = async () => {
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
            const p = await getApprovalRegistry().list('u1');
            if (p.length > 0) return p[0];
            await new Promise((r) => setTimeout(r, 5));
        }
        throw new Error('승인 대기가 생기지 않았다');
    };

    it('승인 전에는 도구를 실행하지 않고 승인함에서 기다린다 — 거절하면 실행 0회로 끝난다', async () => {
        const done = new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '끝나지 않는 작업', maxTurns: 1 } as never);
        const pending = await firstPending();
        expect(pending.toolName).toBe('web_search');
        expect(mockExecuteTool).not.toHaveBeenCalled();
        await getApprovalRegistry().reject(pending.approvalId, 'u1');
        await done;
        expect(mockExecuteTool).not.toHaveBeenCalled();
    });

    it('승인하면 그 호출을 한 번 실행한다', async () => {
        const done = new AgentTaskService().execute({ taskId: 't1', userId: 'u1', goal: '끝나지 않는 작업', maxTurns: 1 } as never);
        const pending = await firstPending();
        expect(mockExecuteTool).not.toHaveBeenCalled();
        await getApprovalRegistry().approve(pending.approvalId, 'u1');
        await done;
        expect(mockExecuteTool).toHaveBeenCalledTimes(1);
        expect(mockExecuteTool.mock.calls[0][0]).toBe('web_search');
    });
});
