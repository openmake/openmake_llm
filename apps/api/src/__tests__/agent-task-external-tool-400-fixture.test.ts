/**
 * 외부 도구 판정(하네스 P1) 합성 400 격리 시험 — Agent Task 실행 루프 전체(운영 2026-12-13 12:31:45 사례의 재현).
 *
 * 운영(observe)에서 agent 배정이 외부 모델인 읽기 전용 작업이 자동 도구 선택 400 을 받아 5초 만에 failed(스텝 0)로 끝났고,
 * 기록은 `path=agent reason=tool_unsupported requirement=optional switches=0 outcome=observed` 였다. enforce 였다면 그 작업이 어떻게
 * 끝나는지는 확인된 적이 없다. 여기서는 실제 실행 루프(AgentTaskService)·실제 디스패치(task-queue)·실제 role 해석기(resolveRoleClient)·
 * 실제 LLMClient 를 쓰고, 외부 모델은 "자동 도구 선택을 켜지 않은 upstream" 대역(직결), 내부 모델(완료 판정 포함)은 로컬 대역에 붙인다.
 * DB 만 메모리 저장소로 바꾼다(interrupt-resume fixture 와 같은 방식).
 *
 * 범위 밖: TASK_SANDBOX_ENABLED=false 라 taskRuntime 이 없어 계획(plan)이 턴에 실리지 않는다 — 실행 루프의 도구 턴은 늘 optional 이다
 * (운영 사례와 같다). 필수 턴(미완 계획 단계)의 전환은 services/agent-task/__tests__/external-tool-synthetic-400 이 턴 단위로 본다.
 */
import { startAutoToolChoiceUpstream, textReply, type AutoToolChoiceUpstream } from './utils/auto-tool-choice-upstream';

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
jest.mock('../config/external-providers', () => {
    const actual = jest.requireActual('../config/external-providers');
    const base = actual.EXTERNAL_PROVIDER_CATALOG.find((p: { sdkType: string }) => p.sdkType === 'openai-compatible');
    return { ...actual, EXTERNAL_PROVIDER_CATALOG: [...actual.EXTERNAL_PROVIDER_CATALOG, { ...base, id: 'ext-synth', displayName: 'Synthetic', models: [] }] };
});
let mockLocalBaseURL = '';
let mockExternalBaseURL = '';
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

const history = require('../utils/harness-history') as typeof import('../utils/harness-history');

const GOAL = '레코드 7의 상태를 읽어서 한 문장으로 알려 줘';
const FINAL = '레코드 7은 정상 상태입니다. 요청하신 내용을 한 문장으로 정리했습니다.';
const VERDICT = '{"verdict":"achieved","reason":"목표를 달성했습니다."}';
type Body = Record<string, unknown> & { messages?: Array<{ role: string; content?: unknown }>; tools?: unknown[] };

let external: AutoToolChoiceUpstream;
let local: AutoToolChoiceUpstream;
let approver: TestApprover;
let historySpy: jest.SpyInstance;
const routes = () => historySpy.mock.calls.filter((c) => c[0] === 'tool_route').map((c) => (c[1] as { taskId?: string; route: Record<string, unknown> }));
/** 작업 대화(두 번째 메시지가 목표)인가 — 완료 판정 등 다른 호출과 가른다 */
const isTaskConv = (b: Body): boolean => b.messages?.[1]?.content === GOAL;

async function waitFor(what: string, pred: () => boolean, timeoutMs = 8000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (!pred()) {
        if (Date.now() > until) throw new Error(`기다리다 시간 초과: ${what} (status=${store.task.status}, 외부 ${external.shapes.length}건, 로컬 ${local.shapes.length}건)`);
        await new Promise((r) => setTimeout(r, 20));
    }
}
async function runTask(): Promise<void> {
    void dispatchAgentTask({ taskId: 't1', userId: 'u1', run: () => new AgentTaskService().execute({ taskId: 't1', userId: 'u1', userRole: 'user', goal: GOAL, maxTurns: 6 } as never) });
    await waitFor('작업 종료', () => TERMINAL.has(store.task.status) && !getAgentTaskQueue().has('t1'));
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
    // 내부 모델: 완료 판정에는 달성 판정, 작업 대화가 오면(전환됐다면) 최종 답
    local.reset({ mode: 'accept', reply: (_n, b) => textReply(isTaskConv(b as Body) ? FINAL : VERDICT) });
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

describe('운영 사례 재현 — agent 배정이 외부 모델인 계획 없는 작업(도구 턴 optional)이 자동 도구 선택 400 을 받으면', () => {
    it('observe(운영 현재 설정): 기록만 하고 작업은 실패로 끝난다 — 외부 1회, 내부 작업 턴 0회, 도구 실행 0회', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        await runTask();

        expect(store.task.status).toBe('failed');
        expect(String(store.task.error)).toContain('400');
        expect(external.shapes).toEqual([{ stream: false, toolCount: 2, toolChoice: undefined, rejected: true }]);
        expect((local.fixture.requests as Body[]).filter(isTaskConv)).toHaveLength(0);
        expect(executeTool).not.toHaveBeenCalled();
        expect(routes()).toEqual([{ taskId: 't1', route: {
            path: 'agent', requested: 'ext-synth:big-model', reason: 'tool_unsupported', requirement: 'optional', switches: 0, outcome: 'observed', latencyMs: expect.any(Number),
        } }]);
    });

    it('enforce / false: 내부로 전환하지 않고 같은 외부 모델이 도구 없이 답해 작업이 끝난다 — 400 은 작업당 1회, 도구 실행 0회', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        await runTask();

        expect(store.task.status).toBe('completed');
        expect(String(store.task.result)).toContain(FINAL);
        // 턴 1: 도구를 실은 요청이 400 → 같은 모델로 도구 없이 다시(본문 답). 도구 없이 답한 첫 턴은 기존 재촉(pickNoToolNudge)으로 턴 2 가 되고,
        // 턴 2 는 같은 작업의 판정이 남아 보내기 전에 도구를 뺀다 — 400 은 작업당 1회, 작업 전체가 도구 없이 끝난다
        expect(external.shapes).toEqual([
            { stream: false, toolCount: 2, toolChoice: undefined, rejected: true },
            { stream: false, toolCount: 0, toolChoice: undefined, rejected: false },
            { stream: false, toolCount: 0, toolChoice: undefined, rejected: false },
        ]);
        expect(store.task.current_turn).toBe(2);
        // 내부 모델은 작업 대화를 받지 않았다(완료 판정만) — 전환 0회
        expect((local.fixture.requests as Body[]).filter(isTaskConv)).toHaveLength(0);
        expect(executeTool).not.toHaveBeenCalled();
        expect(routes().map((r) => r.route)).toEqual([1, 2].map(() => ({
            path: 'agent', requested: 'ext-synth:big-model', reason: 'tool_unsupported', requirement: 'optional', switches: 0, outcome: 'text-only', latencyMs: expect.any(Number),
        })));
        expect(routes().every((r) => r.taskId === 't1')).toBe(true);
        expect(historySpy.mock.calls.filter((c) => c[0] === 'model_fallback')).toHaveLength(0);
    });
});
