/**
 * 역할 모델 전환 결정(role-model-switch 2단계) — Agent Task 실행 루프 전체.
 *
 * agent 배정이 외부 모델인 작업에서 외부가 402(크레딧 소진)를 돌려주면 사용자 설정대로 묻거나(ask)·자동 전환하거나(auto)·멈춘다(never).
 * 실제 실행 루프(AgentTaskService)·실제 디스패치·실제 role 해석기·실제 LLMClient·실제 승인 레지스트리를 쓰고, 외부·내부 모델은 대역 서버에 붙인다.
 * DB 는 메모리 저장소(외부 도구 400 fixture 와 같은 방식). 사용자 설정만 대역으로 정한다.
 */
import { startAutoToolChoiceUpstream, textReply, toolCallReply, type AutoToolChoiceUpstream } from './utils/auto-tool-choice-upstream';
import type { FixtureReply } from './utils/llm-fixture-server';

type Row = Record<string, unknown> & { id: string; status: string };
const store: { task: Row; steps: Array<Record<string, unknown>> } = { task: { id: 't1', status: 'pending' }, steps: [] };
const CAMEL_TO_COLUMN: Record<string, string> = { currentTurn: 'current_turn', totalTokens: 'total_tokens', terminalNotifyPending: 'terminal_notify_pending' };
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const fakeDb = {
    getAgentTask: async () => ({ ...store.task }),
    updateAgentTask: async (_id: string, u: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(u)) store.task[CAMEL_TO_COLUMN[k] ?? k] = v;
        if (typeof u.status === 'string' && TERMINAL.has(u.status)) store.task.completed_at = new Date();
    },
    addAgentTaskStep: async (s: Record<string, unknown>) => { store.steps.push(s); },
    deleteAgentTaskSteps: async () => { store.steps.length = 0; },
    getLatestAgentTaskStep: async () => {
        const last = [...store.steps].sort((a, b) => Number(b.stepNumber) - Number(a.stepNumber))[0];
        return last ? { step_number: last.stepNumber, content: last.content } : null;
    },
    getUserById: async () => ({ role: 'user' }),
};
jest.mock('../data/models/unified-database', () => ({ getUnifiedDatabase: () => fakeDb, getPool: () => ({}) }));

const repoOf = (impl: Record<string, (...a: never[]) => unknown>) => new Proxy(impl, { get: (t, k: string) => t[k] ?? (async () => undefined) });
jest.mock('../data/repositories/agent-task-repository', () => ({
    ...jest.requireActual('../data/repositories/agent-task-repository'),
    AgentTaskRepository: jest.fn().mockImplementation(() => repoOf({})),
}));
jest.mock('../data/repositories/agent-task-checkpoint-repository', () => ({
    AgentTaskCheckpointRepository: jest.fn().mockImplementation(() => repoOf({ getToolCallJournal: async () => new Map() })),
}));
jest.mock('../data/repositories/agent-task-run-repository', () => ({
    ...jest.requireActual('../data/repositories/agent-task-run-repository'),
    AgentTaskRunRepository: jest.fn().mockImplementation(() => repoOf({ countRecoveriesWithoutProgress: async () => 0 })),
}));
jest.mock('../data/repositories/agent-task-park-repository', () => ({
    AgentTaskParkRepository: jest.fn().mockImplementation(() => repoOf({ getParkReason: async () => null })),
}));
// 승인 저장소는 대역 없이 둔다(getPool 이 빈 객체라 조회가 실패한다) — 물은 횟수 조회 실패는 0 으로 본다(model-switch)
// 사용자 설정(전환 방식) — 시험마다 정한다
let mockPrefs: Record<string, unknown> = {};
jest.mock('../data/repositories/user-repository', () => ({
    ...jest.requireActual('../data/repositories/user-repository'),
    UserRepository: jest.fn().mockImplementation(() => repoOf({ getPreferences: async () => mockPrefs })),
}));

let mockLocalBaseURL = '';
let mockExternalBaseURL = '';
jest.mock('../config/external-providers', () => {
    const actual = jest.requireActual('../config/external-providers');
    const base = actual.EXTERNAL_PROVIDER_CATALOG.find((p: { sdkType: string }) => p.sdkType === 'openai-compatible');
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
jest.mock('../addon-host/contributions', () => ({ ...jest.requireActual('../addon-host/contributions'), contributedToolRisk: () => ({ web_search: 'read' }) }));
const executeTool = jest.fn();
jest.mock('../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools: jest.fn().mockResolvedValue([{ type: 'function', function: { name: 'web_search', description: 'web_search', parameters: { type: 'object', properties: { query: { type: 'string' } } } } }]),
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
import { getApprovalRegistry, type PendingApproval } from '../services/task-sandbox/approval-gate';
import { startTestApprover, type TestApprover } from './utils/test-approver';

const GOAL = '레코드 7의 상태를 읽어서 한 문장으로 알려 줘';
const FINAL = '레코드 7은 정상 상태입니다. 요청하신 내용을 한 문장으로 정리했습니다.';
const VERDICT = '{"verdict":"achieved","reason":"목표를 달성했습니다."}';
type Body = Record<string, unknown> & { messages?: Array<{ role: string; content?: unknown }> };
const CREDIT_402: FixtureReply = { kind: 'error', status: 402, body: { error: { message: 'Insufficient credits. Add more using the billing page.', type: 'payment_required' } } };

let external: AutoToolChoiceUpstream;
let local: AutoToolChoiceUpstream;
let approver: TestApprover;
const isTaskConv = (b: Body): boolean => b.messages?.[1]?.content === GOAL;
const hasToolResult = (b: Body): boolean => !!b.messages?.some((m) => m.role === 'tool');
const localTaskRequests = () => (local.fixture.requests as Body[]).filter(isTaskConv);
const stepsOf = (type: string) => store.steps.filter((s) => s.stepType === type).map((s) => String(s.content));

async function waitFor(what: string, pred: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (!(await pred())) {
        if (Date.now() > until) throw new Error(`기다리다 시간 초과: ${what} (status=${store.task.status}, error=${String(store.task.error)})`);
        await new Promise((r) => setTimeout(r, 20));
    }
}
function start(extra: Record<string, unknown> = {}): void {
    void dispatchAgentTask({ taskId: 't1', userId: 'u1', run: () => new AgentTaskService().execute({ taskId: 't1', userId: 'u1', userRole: 'user', goal: GOAL, maxTurns: 6, ...extra } as never) });
}
const finished = () => waitFor('작업 종료', () => TERMINAL.has(store.task.status) && !getAgentTaskQueue().has('t1'));
async function pendingQuestion(): Promise<PendingApproval> {
    let found: PendingApproval | undefined;
    await waitFor('전환 질문', async () => { found = (await getApprovalRegistry().list('u1')).find((p) => p.toolName === 'model_switch'); return !!found; });
    return found!;
}

beforeAll(async () => {
    external = await startAutoToolChoiceUpstream();
    local = await startAutoToolChoiceUpstream();
    mockExternalBaseURL = external.fixture.baseURL;
    mockLocalBaseURL = local.fixture.baseURL;
});
afterAll(async () => { await external.close(); await local.close(); });
beforeEach(() => {
    store.task = { id: 't1', status: 'pending', user_id: 'u1', goal: GOAL, max_turns: 6, executor: 'sandbox', priority: 0, checkpoint: null, plan: null, error: null, updated_at: new Date() };
    store.steps.length = 0;
    mockPrefs = {};
    external.reset({ mode: 'accept', reply: () => CREDIT_402 });
    local.reset({ mode: 'accept', reply: (_n, b) => (isTaskConv(b as Body) ? (hasToolResult(b as Body) ? textReply(FINAL) : toolCallReply('call_l1', 'web_search', { query: '레코드 7' })) : textReply(VERDICT)) });
    executeTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: '정상' }] });
    resetToolEvidenceForTest();
    resetProviderRejectionsForTest();
    resetAgentTaskShutdownForTest();
    approver = startTestApprover('u1'); // 도구 승인만 — 질문(model_switch 포함)은 건너뛴다
});
afterEach(async () => {
    approver.stop();
    AgentTaskService.cancel('t1');
    await waitFor('남은 실행 정리', () => !getAgentTaskQueue().has('t1'));
    getApprovalRegistry().setUnattended('t1', false);
});

describe('외부 402 — 전환 방식 ask(기본)', () => {
    it('묻고 기다리다 "로컬 모델로 계속" 답을 받으면 같은 턴을 내부 모델로 다시 불러 완료한다 — 외부 1회', async () => {
        start();
        const q = await pendingQuestion();
        expect(q.args).toMatchObject({ role: 'agent', fromModel: 'ext-synth:big-model', toModel: 'local-llm:local-agent-model', reason: 'INSUFFICIENT_CREDIT', status: 402,
            answerChoices: ['local_once', 'local_always', 'retry', 'abort'] });
        expect(store.task.status).toBe('paused');
        expect(localTaskRequests()).toHaveLength(0);
        await getApprovalRegistry().answer(q.approvalId, 'local_once', 'u1');
        await finished();

        expect(store.task.status).toBe('completed');
        expect(external.fixture.requests).toHaveLength(1);
        expect(localTaskRequests()).toHaveLength(2);
        expect(stepsOf('model_switch')[0]).toContain('INSUFFICIENT_CREDIT');
        expect(stepsOf('model_fallback')).toEqual([expect.stringContaining('사용자 답에 따라')]);
    });

    it('거절하면 전환하지 않고 role_model_switch_stopped 로 실패한다 — 내부 모델을 부르지 않는다', async () => {
        start();
        const q = await pendingQuestion();
        await getApprovalRegistry().reject(q.approvalId, 'u1');
        await finished();

        expect(store.task.status).toBe('failed');
        expect(store.task.error).toBe('role_model_switch_stopped');
        expect(localTaskRequests()).toHaveLength(0);
        expect(stepsOf('model_switch').at(-1)).toContain('거절');
    });
});

describe('외부 402 — 다른 방식', () => {
    it('never: 묻지 않고 사유를 남긴 뒤 role_model_switch_refused 로 실패한다', async () => {
        mockPrefs = { roleModelFallback: 'never' };
        start();
        await finished();

        expect(store.task.status).toBe('failed');
        expect(store.task.error).toBe('role_model_switch_refused');
        expect(await getApprovalRegistry().list('u1')).toEqual([]);
        expect(localTaskRequests()).toHaveLength(0);
        expect(stepsOf('model_switch')).toEqual([expect.stringContaining('INSUFFICIENT_CREDIT')]);
    });

    it('예약 작업: 설정이 never 여도 묻지 않고 로컬로 전환해 완료하고, 그 사실을 단계에 남긴다', async () => {
        mockPrefs = { roleModelFallback: 'never' };
        start({ unattendedOrigin: 'schedule' });
        await finished();

        expect(store.task.status).toBe('completed');
        expect(await getApprovalRegistry().list('u1')).toEqual([]);
        expect(stepsOf('model_fallback')).toEqual([expect.stringContaining('예약·트리거')]);
    });
});
