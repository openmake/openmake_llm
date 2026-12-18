/**
 * 외부 도구 판정(하네스 P1) 합성 400 격리 시험 — Agent Task 실행 루프 전체(운영 2026-12-13 12:31:45 사례의 재현과 무실행 완료 경로 조사).
 *
 * 운영(observe)에서 agent 배정이 외부 모델인 읽기 전용 작업이 자동 도구 선택 400 을 받아 5초 만에 failed(스텝 0)로 끝났고,
 * 기록은 `requirement=optional outcome=observed` 였다. 그 턴은 계획 없는 첫 행동 턴(도구 결과 0)이라 이제 required(basis=first_action)
 * 로 판정된다. 사용자 결정(2026-12-13): 도구가 필요한 작업이 도구를 한 번도 실행하지 않고 완료되면 안 된다.
 *
 * 실제 실행 루프(AgentTaskService)·실제 디스패치(task-queue)·실제 role 해석기(resolveRoleClient)·실제 LLMClient 를 쓰고, 외부 모델은
 * "자동 도구 선택을 켜지 않은 upstream" 대역(직결), 내부 모델(완료 판정 포함)은 로컬 대역에 붙인다. DB 만 메모리 저장소로 바꾼다
 * (interrupt-resume fixture 와 같은 방식).
 *
 * 강제 정책으로 경로를 변경한 뒤에는 실행 근거 없이 완료할 수 없다.
 *
 * 범위 밖: TASK_SANDBOX_ENABLED=false 라 taskRuntime 이 없어 계획(plan)이 턴에 실리지 않는다 — pending_plan 은 나오지 않는다.
 * 필수 턴(미완 계획 단계)의 전환은 services/agent-task/__tests__/external-tool-synthetic-400 이 턴 단위로 본다.
 */
import { startAutoToolChoiceUpstream, textReply, toolCallReply, type AutoToolChoiceUpstream } from './utils/auto-tool-choice-upstream';
import type { FixtureReply } from './utils/llm-fixture-server';

// ── 메모리 저장소: 작업 행 하나와 단계 기록 ──
type Row = Record<string, unknown> & { id: string; status: string };
const store: { task: Row; steps: Array<Record<string, unknown>>; inFlight: string | null; events: string[] } = {
    task: { id: 't1', status: 'pending' }, steps: [], inFlight: null, events: [],
};
const CAMEL_TO_COLUMN: Record<string, string> = { currentTurn: 'current_turn', totalTokens: 'total_tokens', terminalNotifyPending: 'terminal_notify_pending' };
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const fakeDb = {
    getAgentTask: async () => ({ ...store.task }),
    updateAgentTask: async (_id: string, u: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(u)) store.task[CAMEL_TO_COLUMN[k] ?? k] = v;
        if (typeof u.status === 'string') { store.events.push(u.status); if (TERMINAL.has(u.status)) store.task.completed_at = new Date(); }
    },
    addAgentTaskStep: async (s: Record<string, unknown>) => { store.steps.push(s); },
    deleteAgentTaskSteps: async () => { store.steps.length = 0; },
    getAgentTaskSteps: async () => [...store.steps],
    getUserById: async () => ({ role: 'user' }),
};
jest.mock('../data/models/unified-database', () => ({ getUnifiedDatabase: () => fakeDb, getPool: () => ({}) }));

/** 이름 붙인 동작만 저장소에 닿고, 나머지 저장소 메서드는 아무 일도 하지 않는다(관측·이력 기록). */
const repoOf = (impl: Record<string, (...a: never[]) => unknown>) => new Proxy(impl, {
    get: (t, k: string) => t[k] ?? (async () => undefined),
});
jest.mock('../data/repositories/agent-task-repository', () => ({
    ...jest.requireActual('../data/repositories/agent-task-repository'),
    AgentTaskRepository: jest.fn().mockImplementation(() => repoOf({})),
}));
jest.mock('../data/repositories/agent-task-checkpoint-repository', () => ({
    AgentTaskCheckpointRepository: jest.fn().mockImplementation(() => repoOf({
        setInFlightToolCall: async (_id: never, callId: never) => { store.inFlight = callId; },
        getInFlightToolCall: async () => store.inFlight,
        getToolCallJournal: async (_id: never, ids: never) => new Map(store.steps
            .filter((s) => s.stepType === 'tool_result' && (ids as string[]).includes(String(s.toolCallId)))
            .map((s) => [String(s.toolCallId), String(s.content)])),
    })),
}));
jest.mock('../data/repositories/agent-task-run-repository', () => ({
    ...jest.requireActual('../data/repositories/agent-task-run-repository'),
    AgentTaskRunRepository: jest.fn().mockImplementation(() => repoOf({ countRecoveriesWithoutProgress: async () => 0 })),
}));
jest.mock('../data/repositories/agent-task-park-repository', () => ({
    AgentTaskParkRepository: jest.fn().mockImplementation(() => repoOf({ getParkReason: async () => null })),
}));

// ── 모델: 외부는 실제 role 해석기가 만든 클라이언트(직결) 그대로, 주소 없는 내부 클라이언트만 로컬 대역으로 ──
let mockLocalBaseURL = '';
let mockExternalBaseURL = '';
jest.mock('../config/external-providers', () => {
    const actual = jest.requireActual('../config/external-providers');
    const base = actual.EXTERNAL_PROVIDER_CATALOG.find((p: { sdkType: string }) => p.sdkType === 'openai-compatible');
    // 기본 주소는 외부 대역 — 실제 공급자 주소가 어느 경로에도 남지 않는다
    const synth = { ...base, id: 'ext-synth', displayName: 'Synthetic', models: [], get defaultBaseUrl() { return mockExternalBaseURL; } };
    const catalog = [...actual.EXTERNAL_PROVIDER_CATALOG, synth];
    return { ...actual, EXTERNAL_PROVIDER_CATALOG: catalog, getProviderCatalogEntry: (id: string) => catalog.find((e: { id: string }) => e.id === id) };
});
jest.mock('../llm', () => {
    const actual = jest.requireActual('../llm');
    return { ...actual, createClient: (cfg: Record<string, unknown> = {}) => actual.createClient(cfg.baseUrl ? cfg : { ...cfg, baseUrl: mockLocalBaseURL, apiKey: 'fixture', quotaExempt: true, maxRetries: 0 }) };
});
jest.mock('../services/model-role-resolver', () => {
    const actual = jest.requireActual('../services/model-role-resolver');
    return {
        ...actual,
        resolveRoleClientForUser: (role: string, userId?: string) => actual.resolveRoleClient(role, {
            userId,
            userMappingLookup: { getRoleModel: async (_u: string, r: string) => (r === 'agent' ? 'ext-synth:big-model' : null) },
            externalKeysRepo: {
                getByUserAndProvider: async () => ({ enabled: true, authMethod: 'api_key', baseUrl: mockExternalBaseURL }),
                decryptKey: async () => 'fixture-user-key',
                recordUsage: async () => undefined,
            },
        }),
    };
});
jest.mock('../config/model-roles', () => ({ ...jest.requireActual('../config/model-roles'), getModelForRole: (role: string) => `local-${role}-model` }));
jest.mock('../services/cost/cost-ledger-service', () => ({ ...jest.requireActual('../services/cost/cost-ledger-service'), recordLlmCost: jest.fn() }));
jest.mock('../utils/event-bus', () => ({ emitAgentTaskProgress: jest.fn() }));
jest.mock('../services/PushService', () => ({ getPushService: () => ({ sendPush: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../services/agent-task/task-lease', () => ({
    ...jest.requireActual('../services/agent-task/task-lease'),
    beginTaskLease: async () => ({ acquired: true, end: async () => undefined }),
}));

// ── 도구: 읽기 도구(web_search)와 부작용 도구(send_report — 등급표에 없어 external) ──
jest.mock('../addon-host/contributions', () => ({ ...jest.requireActual('../addon-host/contributions'), contributedToolRisk: () => ({ web_search: 'read' }) }));
const executeTool = jest.fn();
jest.mock('../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools: jest.fn().mockResolvedValue(['web_search', 'send_report'].map((name) => (
            { type: 'function', function: { name, description: name, parameters: { type: 'object', properties: { query: { type: 'string' } } } } }))),
        listTools: jest.fn().mockResolvedValue([]),
        executeTool: (...a: unknown[]) => executeTool(...a),
        getUserToolGroups: () => [],
        normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }),
        callUserServerTool: jest.fn().mockResolvedValue(null),
        runWithUserInputContext: (_c: unknown, fn: () => unknown) => fn(),
        ensureUserToolsForTask: jest.fn().mockResolvedValue(undefined),
        releaseUserToolsForTask: jest.fn().mockResolvedValue(undefined),
        onUserLogin: jest.fn(), onUserLogout: jest.fn(), onChatStart: jest.fn(), onChatEnd: jest.fn(), onServerReady: jest.fn(), shutdown: jest.fn(),
    }),
}));
jest.mock('../runtime-ports/skill-runtime', () => ({
    ...jest.requireActual('../runtime-ports/skill-runtime'),
    getSkillRuntime: () => ({ buildProceduralSkillBlock: async () => '', proceduralHooks: () => undefined,
        buildManifestPrompt: jest.fn().mockResolvedValue(null), getActiveSkillBindings: jest.fn().mockResolvedValue([]),
        getSkillsForAgent: jest.fn().mockResolvedValue([]), buildSkillPrompt: jest.fn().mockResolvedValue(''),
        buildSkillPromptForIds: jest.fn().mockResolvedValue(''), searchActiveSkills: jest.fn().mockResolvedValue([]),
        applyCatalogToTools: async (tools: unknown) => tools, recordUsage: () => { /* no-op */ }, isOfferEnabled: () => false,
    }),
}));

process.env.TASK_SANDBOX_ENABLED = 'false';
process.env.AGENT_TASK_QUEUE_ENABLED = 'false';
process.env.AGENT_TASK_TURN_RETRY_BACKOFF_MS = '1';
process.env.AGENT_TASK_RECOVERY_WAIT_BASE_MS = '1';
process.env.AGENT_TASK_RECOVERY_WAIT_CAP_MS = '1';

import { AgentTaskService } from '../services/AgentTaskService';
import { dispatchAgentTask, getAgentTaskQueue } from '../services/agent-task/task-queue';
import { resetAgentTaskShutdownForTest } from '../services/agent-task/shutdown-drain';
import { resetToolEvidenceForTest } from '../services/external-tool-evidence';
import { resetProviderRejectionsForTest } from '../llm/execution-policy';
import { startTestApprover, type TestApprover } from './utils/test-approver';
import { getMalformedToolArgsResult } from '../prompts/agent-task-turn-loop';
import { buildForkNotice } from '../prompts/agent-task-prompt';
import { cleanConversationForFork } from '../services/agent-task/one-shot-notice';
import { TOOL_EXECUTION_UNVERIFIED_ERROR } from '../services/agent-task/execution-proof';
import type { ChatMessage } from '../llm/types';
import { AGENT_TASK_LIMITS } from '../config/runtime-limits';

const history = require('../utils/harness-history') as typeof import('../utils/harness-history');

const GOAL = '레코드 7의 상태를 읽어서 한 문장으로 알려 줘';
const FINAL = '레코드 7은 정상 상태입니다. 요청하신 내용을 한 문장으로 정리했습니다.';
const VERDICT = '{"verdict":"achieved","reason":"목표를 달성했습니다."}';
const EXT_FULL_ID = 'ext-synth:big-model';
/**
 * 외부 도구 턴의 전송 — 외부 무응답 감시(TURN_EXTERNAL_STREAM_*)가 켜져 있으면 스트리밍이다. 실제 해석기가 만든 API 키 클라이언트(LLMClient)는
 * 청크 신호를 준다(reportsStreamChunks). 감시를 끄면(0) 종전처럼 비스트리밍.
 */
const EXT_TOOL_STREAM = AGENT_TASK_LIMITS.TURN_EXTERNAL_STREAM_IDLE_MS > 0 && AGENT_TASK_LIMITS.TURN_EXTERNAL_STREAM_FIRST_CHUNK_MS > 0;
const SEARCH = 'web_search';
/** 파싱할 수 없는 인자 — 실행기는 실행하지 않고 "인자 불량" 결과만 남긴다 */
const BROKEN_ARGS = 'not json at all {';
type Body = Record<string, unknown> & { messages?: Array<{ role: string; content?: unknown }>; tools?: unknown[] };

let external: AutoToolChoiceUpstream;
let local: AutoToolChoiceUpstream;
let approver: TestApprover;
let historySpy: jest.SpyInstance;
/** 내부 모델이 작업 대화에 답하는 대본(완료 판정 요청에는 늘 달성 판정) */
let localTaskReply: (b: Body) => FixtureReply;
const routes = () => historySpy.mock.calls.filter((c) => c[0] === 'tool_route').map((c) => (c[1] as { taskId?: string; route: Record<string, unknown> }));
const fallbacks = () => historySpy.mock.calls.filter((c) => c[0] === 'model_fallback');
/** 작업 대화(두 번째 메시지가 목표)인가 — 완료 판정 등 다른 호출과 가른다 */
const isTaskConv = (b: Body): boolean => b.messages?.[1]?.content === GOAL;
const hasToolResult = (b: Body): boolean => !!b.messages?.some((m) => m.role === 'tool');
const hasTools = (b: Body): boolean => Array.isArray(b.tools) && b.tools.length > 0;
const localTaskRequests = () => (local.fixture.requests as Body[]).filter(isTaskConv);
const toolResultSteps = () => store.steps.filter((s) => s.stepType === 'tool_result');

async function waitFor(what: string, pred: () => boolean, timeoutMs = 8000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (!pred()) {
        if (Date.now() > until) throw new Error(`기다리다 시간 초과: ${what} (status=${store.task.status}, 외부 ${external.shapes.length}건, 로컬 ${local.shapes.length}건)`);
        await new Promise((r) => setTimeout(r, 20));
    }
}
async function runTask(resume?: unknown, taskId = 't1'): Promise<void> {
    void dispatchAgentTask({ taskId, userId: 'u1', run: () => new AgentTaskService().execute({ taskId, userId: 'u1', userRole: 'user', goal: GOAL, maxTurns: 6, resume } as never) });
    await waitFor('작업 종료', () => TERMINAL.has(store.task.status) && !getAgentTaskQueue().has(taskId));
}

const ENV_KEYS = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK'] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
    external = await startAutoToolChoiceUpstream();
    local = await startAutoToolChoiceUpstream();
    mockExternalBaseURL = external.fixture.baseURL;
    mockLocalBaseURL = local.fixture.baseURL;
});
afterAll(async () => { await external.close(); await local.close(); });
beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    process.env.EXTERNAL_EMPTY_FALLBACK = 'false';
    store.task = { id: 't1', status: 'pending', user_id: 'u1', goal: GOAL, max_turns: 6, executor: 'sandbox', priority: 0, checkpoint: null, plan: null, error: null, updated_at: new Date() };
    store.steps.length = 0; store.events.length = 0; store.inFlight = null;
    external.reset({ mode: 'reject', reply: () => textReply(FINAL) });
    // 내부 모델 기본 대본: 도구를 한 번 부르고, 결과를 받으면 최종 답
    localTaskReply = (b) => (hasToolResult(b) ? textReply(FINAL) : toolCallReply('call_l1', SEARCH, { query: '레코드 7' }));
    local.reset({ mode: 'accept', reply: (_n, b) => (isTaskConv(b as Body) ? localTaskReply(b as Body) : textReply(VERDICT)) });
    executeTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: '정상' }] });
    resetToolEvidenceForTest();
    resetProviderRejectionsForTest();
    resetAgentTaskShutdownForTest();
    approver = startTestApprover('u1');
    historySpy = jest.spyOn(history, 'historyEvent');
});
afterEach(async () => {
    approver.stop();
    AgentTaskService.cancel('t1');
    await waitFor('남은 실행 정리', () => !getAgentTaskQueue().has('t1'));
    historySpy.mockRestore();
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

describe('운영 사례 재현 — agent 배정이 외부 모델인 계획 없는 작업이 첫 행동 턴에 자동 도구 선택 400 을 받으면', () => {
    it('observe(운영 현재 설정): 기록만 하고 작업은 실패로 끝난다 — 기록은 required/first_action/observed, 외부 1회, 도구 실행 0회', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        await runTask();

        expect(store.task.status).toBe('failed');
        expect(String(store.task.error)).toContain('400');
        expect(external.shapes).toEqual([{ stream: EXT_TOOL_STREAM,toolCount: 2, toolChoice: undefined, rejected: true }]);
        expect(localTaskRequests()).toHaveLength(0);
        expect(executeTool).not.toHaveBeenCalled();
        expect(routes()).toEqual([{ taskId: 't1', route: {
            path: 'agent', via: 'direct', requested: EXT_FULL_ID, reason: 'tool_unsupported', requirement: 'required', basis: 'first_action',
            decision: 'local', switches: 0, outcome: 'observed', latencyMs: expect.any(Number),
        } }]);
    });

    it('enforce / false: 내부로 1회 전환하고 내부 모델이 도구를 실제로 실행한 뒤 완료한다 — 외부 1회, 도구 실행 1회', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        await runTask();

        expect(store.task.status).toBe('completed');
        expect(String(store.task.result)).toContain(FINAL);
        // 외부는 도구를 실은 첫 요청 1건(거절)뿐 — 도구를 뺀 외부 재질문이 없다
        expect(external.shapes).toEqual([{ stream: EXT_TOOL_STREAM,toolCount: 2, toolChoice: undefined, rejected: true }]);
        // 내부 모델이 같은 턴을 이어 도구를 부르고(1), 결과를 받아 답했다(2)
        expect(localTaskRequests()).toHaveLength(2);
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(executeTool.mock.calls[0][0]).toBe(SEARCH);
        expect(toolResultSteps().map((s) => s.toolCallId)).toEqual(['call_l1']);
        expect(routes()).toEqual([{ taskId: 't1', route: {
            path: 'agent', via: 'direct', requested: EXT_FULL_ID, served: 'local-llm:local-agent-model',
            reason: 'tool_unsupported', requirement: 'required', basis: 'first_action', switches: 1, outcome: 'switched',
        } }]);
        expect(fallbacks()).toHaveLength(1);
    });
});

describe('무실행 완료 경로 조사(enforce / false) — 도구 실행 0회로 completed 가 되는가', () => {
    beforeEach(() => { process.env.EXTERNAL_TOOL_POLICY = 'enforce'; });

    it('막힘: 내부 전환 뒤 내부 모델도 400 이면 다시 전환하지 않고 작업이 실패한다(completed 아님)', async () => {
        local.mode = 'reject';
        await runTask();

        expect(store.task.status).toBe('failed');
        expect(String(store.task.error)).toContain('400');
        expect(external.shapes.map((s) => s.rejected)).toEqual([true]);
        expect(localTaskRequests()).toHaveLength(1);
        expect(executeTool).not.toHaveBeenCalled();
        expect(routes().map((r) => r.route)).toEqual([expect.objectContaining({ basis: 'first_action', switches: 1, outcome: 'switched' })]);
        expect(fallbacks()).toHaveLength(1);
    });

    it('현행: 도구를 실행한 뒤 다음 턴에 400 이 나면 optional(tool_history) 로 도구 없이 이어 완료한다 — 도구 실행 1회(무실행 아님)', async () => {
        // 게이트웨이가 자동 도구 선택을 켠 배포와 끈 배포 사이를 오간 경우 — 첫 도구 요청만 받아들여진다
        external.acceptFirstToolRequests = 1;
        external.reply = (_n, b) => (hasTools(b as Body) ? toolCallReply('call_e1', SEARCH, { query: '레코드 7' }) : textReply(FINAL));
        await runTask();

        expect(store.task.status).toBe('completed');
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(external.shapes).toEqual([
            { stream: EXT_TOOL_STREAM,toolCount: 2, toolChoice: undefined, rejected: false },
            { stream: EXT_TOOL_STREAM,toolCount: 2, toolChoice: undefined, rejected: true },
            { stream: EXT_TOOL_STREAM,toolCount: 0, toolChoice: undefined, rejected: false },
        ]);
        expect(localTaskRequests()).toHaveLength(0);
        expect(routes().map((r) => r.route)).toEqual([expect.objectContaining({ requirement: 'optional', basis: 'tool_history', switches: 0, outcome: 'text-only' })]);
        expect(fallbacks()).toHaveLength(0);
    });

    it.each([['t1', 'completed'], ['another-task', 'failed']] as const)('재개: 이전 실행 근거는 같은 작업에서만 인정한다 (%s)', async (owner, status) => {
        const conversation = [
            { role: 'system', content: 'test' }, { role: 'user', content: GOAL },
            { role: 'assistant', content: '', tool_calls: [{ id: 'previous', type: 'function', function: { name: SEARCH, arguments: {} } }] },
            { role: 'tool', content: 'ok', tool_name: SEARCH, tool_call_id: 'previous' },
        ];
        store.task.checkpoint = { conversation, completedTurn: 0, executionProof: { taskId: owner, executedTool: true, required: true } };
        await runTask({ conversation, fromTurn: 1, fromStep: 2 });
        expect(executeTool).not.toHaveBeenCalled();
        expect(store.task.status).toBe(status);
        expect(routes().map((r) => r.route)).toEqual([expect.objectContaining({ outcome: 'text-only' })]);
    });

    it('전환 뒤 도구 자체가 실패해도 성공 근거를 만들지 않는다', async () => {
        executeTool.mockRejectedValue(new Error('test tool failure'));
        await runTask();
        expect(store.task.status).toBe('failed');
        expect(store.task.error).toBe(TOOL_EXECUTION_UNVERIFIED_ERROR);
        expect(executeTool).toHaveBeenCalledTimes(1);
    });

    it('내부 전환 뒤 모델이 도구 없이 답해도 실행 근거가 없으면 실패한다', async () => {
        localTaskReply = () => textReply(FINAL);
        await runTask();

        expect(store.task.status).toBe('failed');
        expect(store.task.error).toBe(TOOL_EXECUTION_UNVERIFIED_ERROR);
        expect(executeTool).not.toHaveBeenCalled();
        expect(toolResultSteps()).toHaveLength(0);
        expect(external.shapes).toHaveLength(1);
        // 첫 응답 → 산출물 재촉 → 두 번째 응답에서 완료 차단
        expect(localTaskRequests()).toHaveLength(2);
        expect(localTaskRequests().every(hasTools)).toBe(true);
        expect(routes().map((r) => r.route)).toEqual([expect.objectContaining({ basis: 'first_action', switches: 1, outcome: 'switched' })]);
    });

    it('인자 불량 결과만 남고 400 이후 본문만 받아도 작업 완료로 인정하지 않는다', async () => {
        external.acceptFirstToolRequests = 1;
        external.reply = (_n, b) => (hasTools(b as Body) ? toolCallReply('call_bad', SEARCH, BROKEN_ARGS) : textReply(FINAL));
        await runTask();

        expect(store.task.status).toBe('failed');
        expect(store.task.error).toBe(TOOL_EXECUTION_UNVERIFIED_ERROR);
        expect(executeTool).not.toHaveBeenCalled();
        // 실행 없이 남은 도구 결과 1건(인자 불량 안내) — 이것이 first_action 을 풀었다
        expect(toolResultSteps().map((s) => s.toolCallId)).toEqual(['call_bad']);
        expect(String(toolResultSteps()[0].content)).toContain(getMalformedToolArgsResult(SEARCH));
        expect(external.shapes).toEqual([
            { stream: EXT_TOOL_STREAM,toolCount: 2, toolChoice: undefined, rejected: false },
            { stream: EXT_TOOL_STREAM,toolCount: 2, toolChoice: undefined, rejected: true },
            { stream: EXT_TOOL_STREAM,toolCount: 0, toolChoice: undefined, rejected: false },
        ]);
        expect(localTaskRequests()).toHaveLength(0);
        expect(routes().map((r) => r.route)).toEqual([expect.objectContaining({ requirement: 'optional', basis: 'tool_history', switches: 0, outcome: 'text-only' })]);
    });
});

/** 실행이 실제로 쓴 체크포인트 */
type WrittenCheckpoint = { conversation: ChatMessage[]; completedTurn: number; executionProof?: Record<string, unknown> };
const checkpoint = () => store.task.checkpoint as WrittenCheckpoint;

/**
 * 1차 실행 — 외부 400 → 내부 전환 → 내부 모델이 web_search 를 실제로 실행 → 다음 턴에 내부도 400 이라 실패로 멈춘다.
 * 체크포인트는 실행이 직접 쓴 것을 그대로 두고, 이중·기록만 비워 2차 실행(재개)의 관측을 가른다.
 * 외부 판정 기억(같은 사용자·모델 범위)은 지우지 않는다 — 재개 첫 턴이 전송 전에 도구를 빼는 조건이 그것이다.
 */
async function firstRunExecutesToolThenStops(): Promise<void> {
    local.mode = 'reject';
    local.acceptFirstToolRequests = 1;
    await runTask();
    expect(store.task.status).toBe('failed');
    expect(String(store.task.error)).toContain('400');
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(toolResultSteps().map((s) => s.toolCallId)).toEqual(['call_l1']);
    expect(checkpoint().executionProof).toEqual({ taskId: 't1', executedTool: true, required: true });

    external.reset({ mode: 'reject', reply: () => textReply(FINAL) });
    local.reset({ mode: 'accept', reply: (_n, b) => (isTaskConv(b as Body) ? localTaskReply(b as Body) : textReply(VERDICT)) });
    executeTool.mockClear();
    historySpy.mockClear();
    // 재개 라우트의 claim 과 같은 상태로
    Object.assign(store.task, { status: 'pending', error: null, completed_at: null });
}

describe('재개 근거 경계(enforce / false) — 앞선 실행에서 도구가 성공한 작업을 다시 돌릴 때(제품 수정 없이 관측값 고정)', () => {
    beforeEach(() => { process.env.EXTERNAL_TOOL_POLICY = 'enforce'; });

    // 재개 첫 턴: 대화에 도구 결과가 있어 optional(tool_history), 판정 기억 때문에 전송 전에 도구를 뺀다(외부에 400 없이 도구 0개 요청 1건).
    // 이 실행에서는 도구가 돌지 않는다 — 완료 여부는 체크포인트의 실행 근거만으로 갈린다. 저널(단계 기록)의 성공 결과는 근거로 보지 않는다.
    it.each([
        ['실행이 쓴 근거가 남은 체크포인트', true, 'completed'],
        ['근거 필드가 없는 구버전 체크포인트', false, 'failed'],
    ] as const)('재개(같은 작업): %s → %s', async (_label, keepProof, status) => {
        await firstRunExecutesToolThenStops();
        if (!keepProof) delete checkpoint().executionProof;
        const cp = checkpoint();
        await runTask({ conversation: cp.conversation, fromTurn: cp.completedTurn + 1, fromStep: store.steps.length });

        expect(store.task.status).toBe(status);
        if (status === 'failed') expect(store.task.error).toBe(TOOL_EXECUTION_UNVERIFIED_ERROR);
        expect(executeTool).not.toHaveBeenCalled();
        expect(external.shapes).toEqual([{ stream: EXT_TOOL_STREAM,toolCount: 0, toolChoice: undefined, rejected: false }]);
        expect(localTaskRequests()).toHaveLength(0);
        // 앞선 실행의 성공 결과는 저널에 그대로 있다
        expect(toolResultSteps().map((s) => s.toolCallId)).toEqual(['call_l1']);
        expect(routes().map((r) => r.route)).toEqual([expect.objectContaining({ requirement: 'optional', basis: 'tool_history', switches: 0, outcome: 'text-only' })]);
    });

    it('분기: 원본에서 도구가 성공한 뒤 분기한 작업은 근거를 물려받지 않는다 — 경로가 바뀐 채 추가 도구 없이 마치면 failed(의도된 보수 동작으로 보고, 고치지 않음)', async () => {
        await firstRunExecutesToolThenStops();
        // 분기 경로(agent-task-fork.routes)와 같은 모양: 원본 이력의 대화(근거는 이력에 없다)를 정리하고 안내를 붙여 { conversation, completedTurn } 만 새 작업에 쓴다
        const src = checkpoint();
        const conversation = [...cleanConversationForFork(src.conversation, { stripReplies: true }), { role: 'user' as const, content: buildForkNotice({ restoreEnabled: false }) }];
        store.task = { ...store.task, id: 'fork-1', checkpoint: { conversation, completedTurn: src.completedTurn }, forked_from_task_id: 't1', forked_from_turn: src.completedTurn };
        store.steps.length = 0; // 새 작업 — 단계 기록(저널)도 비어 있다
        await runTask({ conversation, fromTurn: src.completedTurn + 1, fromStep: 0 }, 'fork-1');

        expect(store.task.status).toBe('failed');
        expect(store.task.error).toBe(TOOL_EXECUTION_UNVERIFIED_ERROR);
        expect(executeTool).not.toHaveBeenCalled();
        // 분기 뒤 외부 요청에는 도구가 아예 실리지 않는다 — 계획 단계(pending_plan)가 없으면 새 근거를 만들 길이 없다
        expect(external.shapes).toEqual([{ stream: EXT_TOOL_STREAM,toolCount: 0, toolChoice: undefined, rejected: false }]);
        expect(localTaskRequests()).toHaveLength(0);
        expect(routes()).toEqual([{ taskId: 'fork-1', route: expect.objectContaining({ requirement: 'optional', basis: 'tool_history', switches: 0, outcome: 'text-only' }) }]);
    });
});
