/**
 * AgentTaskService 입력 첨부 파일 주입 + 목표 미달성(goal_incomplete) 종료 판정 검증.
 *
 * ① 샌드박스 OFF: files 가 goal 메시지에 fileContext 로 주입되는지
 * ② 샌드박스 ON: files 가 workspace(uploads/)에 기록되고 goal 에 안내 목록이 붙는지
 * ③ 최종 답변에 [GOAL_INCOMPLETE] 마커가 있으면 completed 대신 failed(goal_incomplete)
 */

let capturedConversation: Array<{ role: string; content: string; images?: string[] }> = [];
/** 모델 호출마다의 대화 스냅샷(부른 차례) */
let turnCalls: Array<typeof capturedConversation> = [];
let chatContent = 'final answer';
/** 다중 턴/judge 시나리오용 응답 큐 — 비어 있으면 chatContent 사용 */
let chatQueue: string[] = [];

const mockChat = jest.fn(async (conv: Array<{ role: string; content: string }>) => {
    capturedConversation = conv.map((m) => ({ ...m })); // 호출 시점 스냅샷(이후 push 로 변형됨)
    turnCalls.push(capturedConversation);
    const content = chatQueue.length > 0 ? chatQueue.shift()! : chatContent;
    return { content, metrics: { prompt_tokens: 1, completion_tokens: 1 } };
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
jest.mock('../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getAgentTask: jest.fn().mockResolvedValue({ id: 't1', status: 'pending' }),
        updateAgentTask,
        addAgentTaskStep: jest.fn().mockResolvedValue(undefined),
        deleteAgentTaskSteps: jest.fn().mockResolvedValue(undefined),
    }),
}));
const mockEnsureUserTools = jest.fn(async (..._a: unknown[]) => undefined);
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
        ensureUserToolsForTask: (...a: unknown[]) => mockEnsureUserTools(...a),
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

jest.mock('../services/addon/integration-gate', () => ({ integrationGate: async () => ({ allowed: true }) }));

// 샌드박스 ON 테스트용 TaskRuntime 목 — 파일 기록 호출을 캡처.
const writeWorkspaceFile = jest.fn().mockResolvedValue(undefined);
jest.mock('../services/task-sandbox/runtime', () => ({
    TaskRuntime: jest.fn().mockImplementation(() => ({
        containerName: 'c1',
        workspacePath: '/tmp/ws-t1',
        create: jest.fn().mockResolvedValue(undefined),
        cleanup: jest.fn().mockResolvedValue(undefined),
        listWorkspace: jest.fn().mockResolvedValue([]),
        writeWorkspaceFile,
        getLLMTools: () => [],
        isTaskTool: () => false,
        setKnownToolNames: jest.fn(),
        getPlanSnapshot: () => [],
        executeTaskTool: jest.fn(),
    })),
    toLLMTool: jest.fn(),
}));

import { AgentTaskService } from '../services/AgentTaskService';
import { TaskRuntime } from '../services/task-sandbox/runtime';
import { __setChatTurnIntegrationsForTest } from '../services/chat-service/turn-integrations';
import { buildTaskTurnContext } from '../prompts/agent-task-turn-context';
import { buildHandoffSummary, compactWithHandoff, handoffToolCallLines, isHandoffSummary } from '../services/agent-task/context-handoff';
import { EGRESS_POLICY } from '../config/egress-policy';

const baseInput = {
    taskId: 't1',
    goal: '업로드한 자료를 분석해서 보고서를 작성해줘.',
    userId: 'u1',
    userRole: 'user' as const,
    maxTurns: 1,
};

/** 지금 읽을 수 있는 자료 — 맡긴 대화(s1)가 연결된 곳. undefined 면 권한을 잃었거나 연결이 풀렸다 */
let readable: string | undefined;
const MATERIAL = {
    name: '자료.md', content: buildTaskTurnContext({ evidence: '연차는 15일', instructions: '', userLang: 'ko' }),
    turnContext: { sessionId: 's1', source: 'p:sA' },
};

function goalMessage(): string {
    return capturedConversation.find((m) => m.role === 'user')?.content ?? '';
}

describe('AgentTaskService 입력 첨부 파일', () => {
    beforeEach(() => {
        capturedConversation = [];
        turnCalls = [];
        chatContent = 'final answer';
        chatQueue = [];
        mockChat.mockClear();
        updateAgentTask.mockClear();
        writeWorkspaceFile.mockClear();
        process.env.TASK_SANDBOX_ENABLED = 'false';
        readable = 'sA';
        __setChatTurnIntegrationsForTest([{ id: 'p', contextSource: async (_userId, sessionId) => (sessionId === 's1' ? readable : undefined) }]);
    });
    afterAll(() => __setChatTurnIntegrationsForTest(null));

    it('샌드박스 OFF: files 내용이 goal 메시지에 fileContext 로 주입된다', async () => {
        await new AgentTaskService().execute({
            ...baseInput,
            files: [{ name: 'data.csv', type: 'text/csv', content: 'a,b\n1,2' }],
        });

        const goal = goalMessage();
        expect(goal).toContain('업로드한 자료를 분석해서');
        expect(goal).toContain('data.csv');
        expect(goal).toContain('a,b');
    });

    it('files 미지정 시 goal 메시지는 변형되지 않는다', async () => {
        await new AgentTaskService().execute(baseInput);
        expect(goalMessage()).toBe(baseInput.goal);
    });

    it('샌드박스 ON: files 가 uploads/ 에 기록되고 goal 에 안내 목록이 붙는다', async () => {
        process.env.TASK_SANDBOX_ENABLED = 'true';
        await new AgentTaskService().execute({
            ...baseInput,
            files: [
                { name: 'report.pdf', content: '추출된 본문 텍스트', extracted: true },
                { name: 'no-content.bin' }, // 추출 실패 — 기록 제외 + 목록에 표기
            ],
        });

        expect(writeWorkspaceFile).toHaveBeenCalledTimes(1);
        expect(writeWorkspaceFile).toHaveBeenCalledWith('uploads/report.pdf.txt', '추출된 본문 텍스트');
        const goal = goalMessage();
        expect(goal).toContain('업로드 파일');
        expect(goal).toContain('uploads/report.pdf.txt');
        expect(goal).toContain('no-content.bin');
        // fileContext(본문 직접 주입)가 아닌 workspace 경로 안내여야 한다
        expect(goal).not.toContain('추출된 본문 텍스트');
    });

    it.each([['false'], ['true']])('맡긴 대화의 자료는 파일로 쓰지 않고 목표 끝에 붙인다 (샌드박스 %s)', async (sandbox) => {
        process.env.TASK_SANDBOX_ENABLED = sandbox;
        await new AgentTaskService().execute({ ...baseInput, files: [MATERIAL] });
        expect(goalMessage()).toBe(`${baseInput.goal}\n\n${MATERIAL.content}`);
        expect(writeWorkspaceFile).not.toHaveBeenCalled();
    });

    describe('맡긴 대화의 자료를 더는 읽을 수 없으면', () => {
        beforeEach(() => { readable = undefined; });

        it('처음부터 다시 돌 때 그 글을 싣지 않고 뺐다고 알린다', async () => {
            await new AgentTaskService().execute({ ...baseInput, files: [MATERIAL] });
            expect(goalMessage()).toContain(baseInput.goal);
            expect(goalMessage()).not.toContain('연차는 15일');
            expect(goalMessage()).toContain('지금은 그 자료를 읽을 수 없어 뺐습니다');
        });

        it('이어 할 때 저장된 대화의 목표에서도 뺀다', async () => {
            const conversation = [
                { role: 'system' as const, content: 's' }, { role: 'user' as const, content: `${baseInput.goal}\n\n${MATERIAL.content}` },
                { role: 'assistant' as const, content: '하던 일' },
            ];
            await new AgentTaskService().execute({ ...baseInput, maxTurns: 2, files: [MATERIAL], resume: { conversation, fromTurn: 1, fromStep: 1 } });
            const [system, goal, reply] = turnCalls[0]; // 마지막 호출은 목표 달성 판정이다
            expect([system.content, reply.content]).toEqual(['s', '하던 일']);
            expect(goal.content.startsWith(baseInput.goal)).toBe(true);
            expect(goal.content).toContain('지금은 그 자료를 읽을 수 없어 뺐습니다');
            expect(JSON.stringify(turnCalls)).not.toContain('연차는 15일');
        });

        describe('대화가 압축된 뒤에 이어 하면', () => {
            const call = (n: number): typeof capturedConversation => [
                { role: 'assistant', content: '', tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'web_search', arguments: { query: `q${n}` } } }] } as never,
                { role: 'tool', content: `결과 ${n} ${'x'.repeat(400)}`, tool_name: 'web_search', tool_call_id: `c${n}` } as never,
            ];
            const material = { ...MATERIAL, content: buildTaskTurnContext({ evidence: '연차는 15일', instructions: `항상 표로 답하라 ${'가'.repeat(900)}`, userLang: 'ko' }) };
            const goal = `${baseInput.goal}\n\n${material.content}`;
            const resume = async (conversation: typeof capturedConversation) => {
                await new AgentTaskService().execute({ ...baseInput, maxTurns: 9, files: [material], resume: { conversation: conversation as never, fromTurn: 5, fromStep: 5 } });
                const summary = turnCalls[0].find((m) => isHandoffSummary(m.content))!.content;
                expect(JSON.stringify(turnCalls)).not.toMatch(/연차는 15일|항상 표로 답하라/);
                expect(summary).toContain(baseInput.goal);
                expect(handoffToolCallLines(summary).length).toBeGreaterThan(0);
                return summary;
            };

            it('요약에 자료의 글이 남아 있지 않다', async () => {
                const conversation = [{ role: 'system', content: 's' }, { role: 'user', content: goal }, ...call(1), ...call(2), ...call(3)];
                expect(compactWithHandoff(conversation as never, 1000, (ms) => ms.reduce((n, m) => n + m.content.length, 0)).dropped).toBeGreaterThan(0);
                const summary = conversation[2].content;
                expect(summary).not.toContain('항상 표로 답하라');
                expect(await resume(conversation)).toBe(summary);
            });

            it('종전 요약에 앞머리가 남은 저장본에서도 빼고, 한 일의 기록은 둔다', async () => {
                const summary = buildHandoffSummary([...call(1), ...call(2)] as never, goal);
                expect(summary).toContain('항상 표로 답하라');
                await resume([{ role: 'system', content: 's' }, { role: 'user', content: goal }, { role: 'user', content: summary }, ...call(3)]);
            });
        });

        it('그 글 때문에 내부 전용이던 작업은 이어 할 때도 내부 전용이다', async () => {
            const policy = EGRESS_POLICY as { INTERNAL_ONLY_SENSITIVITY: string };
            const before = policy.INTERNAL_ONLY_SENSITIVITY;
            process.env.TASK_SANDBOX_ENABLED = 'true';
            const run = async (files: Array<typeof MATERIAL>) => {
                mockChat.mockClear();
                await new AgentTaskService().execute({ ...baseInput, maxTurns: 2, files, resume: { conversation: [{ role: 'system', content: 's' }, { role: 'user', content: baseInput.goal }], fromTurn: 1, fromStep: 1 } });
                return { cfg: jest.mocked(TaskRuntime).mock.calls.at(-1)![2], webSearch: JSON.stringify((mockChat.mock.calls[0] as unknown[]).slice(1)).includes('web_search') };
            };
            try {
                policy.INTERNAL_ONLY_SENSITIVITY = 'confidential';
                const secret = { ...MATERIAL, content: buildTaskTurnContext({ evidence: '[대외비] 인수 계획', instructions: '', userLang: 'ko' }) };
                expect(await run([secret])).toMatchObject({ cfg: { internalOnly: true, browserEnabled: false, network: 'none' }, webSearch: false });
                expect(mockEnsureUserTools).toHaveBeenLastCalledWith('u1', expect.any(String), { startServers: false });
                const open = await run([MATERIAL]);
                expect(mockEnsureUserTools).toHaveBeenLastCalledWith('u1', expect.any(String), { startServers: true });
                expect([open.cfg?.internalOnly, open.webSearch]).toEqual([undefined, true]);
            } finally { policy.INTERNAL_ONLY_SENSITIVITY = before; }
        });

        it('전역 메모리에 쓰는 도구는 그대로 싣지 않는다', async () => {
            process.env.TASK_SANDBOX_ENABLED = 'true';
            await new AgentTaskService().execute({ ...baseInput, files: [MATERIAL] });
            expect(jest.mocked(TaskRuntime).mock.calls.at(-1)![7]?.memoryIsolated).toBe(true);
        });
    });

    it('맡긴 대화의 자료를 받은 작업에는 전역 메모리에 쓰는 도구를 싣지 않는다', async () => {
        process.env.TASK_SANDBOX_ENABLED = 'true';
        const isolated = async (files: Parameters<AgentTaskService['execute']>[0]['files']): Promise<unknown> => {
            await new AgentTaskService().execute({ ...baseInput, files });
            return (jest.mocked(TaskRuntime).mock.calls.at(-1)![7])?.memoryIsolated;
        };
        expect(await isolated([MATERIAL])).toBe(true);
        expect(await isolated([{ ...MATERIAL, content: '' }])).toBe(true); // 검색이 실패해 넘긴 글이 없는 작업
        expect(await isolated([{ name: 'a.md', content: '붙인 파일' }])).toBe(false);
    });

    it('샌드박스 ON: 바이너리 원본(data)과 추출 텍스트가 uploads/ 에 병행 기록된다', async () => {
        process.env.TASK_SANDBOX_ENABLED = 'true';
        await new AgentTaskService().execute({
            ...baseInput,
            files: [{
                name: 'stats.xlsx',
                data: Buffer.from('xlsx-binary').toString('base64'),
                content: '추출 텍스트',
                extracted: true,
            }],
        });

        expect(writeWorkspaceFile).toHaveBeenCalledTimes(2);
        expect(writeWorkspaceFile).toHaveBeenCalledWith('uploads/stats.xlsx', expect.any(Buffer));
        expect(writeWorkspaceFile).toHaveBeenCalledWith('uploads/stats.xlsx.txt', '추출 텍스트');
        const binCall = writeWorkspaceFile.mock.calls.find((c) => c[0] === 'uploads/stats.xlsx');
        expect((binCall![1] as Buffer).toString('utf8')).toBe('xlsx-binary');
        const goal = goalMessage();
        expect(goal).toContain('uploads/stats.xlsx');
        expect(goal).toContain('uploads/stats.xlsx.txt');
    });

    it('샌드박스 ON: 텍스트 파일(원본 data + 디코딩 content, extracted 없음)은 원본만 한 번 기록된다', async () => {
        process.env.TASK_SANDBOX_ENABLED = 'true';
        await new AgentTaskService().execute({
            ...baseInput,
            files: [{ name: 'sales.csv', type: 'text/csv', data: Buffer.from('a,b\n1,2').toString('base64'), content: 'a,b\n1,2' }],
        });

        expect(writeWorkspaceFile).toHaveBeenCalledTimes(1);
        expect(writeWorkspaceFile).toHaveBeenCalledWith('uploads/sales.csv', expect.any(Buffer));
        expect((writeWorkspaceFile.mock.calls[0][1] as Buffer).toString('utf8')).toBe('a,b\n1,2');
    });

    it('최종 답변에 [GOAL_INCOMPLETE] 마커가 있으면 failed(goal_incomplete) 로 종료', async () => {
        chatContent = '[GOAL_INCOMPLETE]\n업로드된 자료가 없어 보고서를 작성할 수 없습니다.';
        await new AgentTaskService().execute(baseInput);

        expect(updateAgentTask).toHaveBeenCalledWith('t1', expect.objectContaining({
            status: 'failed',
            error: 'goal_incomplete',
        }));
        const failedCall = updateAgentTask.mock.calls.find((c) => c[1]?.status === 'failed');
        expect(failedCall![1].result).toContain('업로드된 자료가 없어');
        expect(failedCall![1].result).not.toContain('[GOAL_INCOMPLETE]');
        // completed 로 기록된 적이 없어야 한다
        expect(updateAgentTask.mock.calls.some((c) => c[1]?.status === 'completed')).toBe(false);
    });

    it('이미지: goal 메시지 vision 채널로 주입되고, 샌드박스 ON 이면 uploads/ 에도 기록', async () => {
        process.env.TASK_SANDBOX_ENABLED = 'true';
        const dataUrl = `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`;
        await new AgentTaskService().execute({ ...baseInput, images: [dataUrl] });

        const userMsg = capturedConversation.find((m) => m.role === 'user');
        expect(userMsg?.images).toEqual([dataUrl]);
        expect(writeWorkspaceFile).toHaveBeenCalledWith('uploads/image_1.png', expect.any(Buffer));
        const call = writeWorkspaceFile.mock.calls.find((c) => c[0] === 'uploads/image_1.png');
        expect((call![1] as Buffer).toString('utf8')).toBe('png-bytes');
        expect(goalMessage()).toContain('uploads/image_1.png');
    });

    it('이미지: 샌드박스 OFF 여도 vision 채널 주입은 유지된다', async () => {
        const dataUrl = `data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}`;
        await new AgentTaskService().execute({ ...baseInput, images: [dataUrl] });

        const userMsg = capturedConversation.find((m) => m.role === 'user');
        expect(userMsg?.images).toEqual([dataUrl]);
        expect(writeWorkspaceFile).not.toHaveBeenCalled();
    });

    it('judge 미달성 판정 시 마커 없이도 failed(goal_incomplete) 로 종료', async () => {
        // 턴0=계획(재촉) → 턴1=마커 없는 "수행 불가" 최종 답변 → judge 호출 → 미달성
        chatQueue = [
            '1. 자료 확인 2. 분석 3. 보고서 작성 계획입니다.',
            '업로드된 자료가 없어 보고서를 작성할 수 없습니다. 다시 업로드해 주세요.',
            '{"achieved": false, "reason": "필요한 입력 자료가 없어 수행하지 못함"}',
        ];
        await new AgentTaskService().execute({ ...baseInput, maxTurns: 3 });

        expect(mockChat).toHaveBeenCalledTimes(3); // 본 루프 2회 + judge 1회
        expect(updateAgentTask).toHaveBeenCalledWith('t1', expect.objectContaining({
            status: 'failed',
            error: 'goal_incomplete',
        }));
        expect(updateAgentTask.mock.calls.some((c) => c[1]?.status === 'completed')).toBe(false);
    });

    it('judge 달성 판정 시 completed 유지', async () => {
        chatQueue = [
            '분석 계획입니다.',
            '요청하신 보고서입니다: 핵심 지표는 다음과 같습니다...',
            '{"achieved": true, "reason": "보고서 본문을 작성함"}',
        ];
        await new AgentTaskService().execute({ ...baseInput, maxTurns: 3 });

        expect(mockChat).toHaveBeenCalledTimes(3);
        expect(updateAgentTask).toHaveBeenCalledWith('t1', expect.objectContaining({ status: 'completed' }));
        expect(updateAgentTask.mock.calls.some((c) => c[1]?.status === 'failed')).toBe(false);
    });

    it('아티팩트가 있는 최종 답변은 판정을 적용하지 않고 completed — 셰도우는 기록만', async () => {
        chatQueue = [
            '<artifact id="report" kind="markdown" title="보고서">본문</artifact> 보고서를 작성했습니다.',
            // 셰도우 판정이 미달성이어도 완료를 뒤집지 않는다(적용 조건은 아티팩트 0 그대로).
            '{"achieved": false, "reason": "목표와 무관한 산출물"}',
        ];
        await new AgentTaskService().execute(baseInput);

        expect(mockChat).toHaveBeenCalledTimes(2); // 본 루프 1회 + 셰도우 judge 1회
        expect(updateAgentTask).toHaveBeenCalledWith('t1', expect.objectContaining({ status: 'completed' }));
        expect(updateAgentTask.mock.calls.some((c) => c[1]?.status === 'failed')).toBe(false);
    });
});
