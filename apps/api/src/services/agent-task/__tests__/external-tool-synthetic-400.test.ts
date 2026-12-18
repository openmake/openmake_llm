/**
 * 외부 도구 판정(하네스 P1) 합성 400 격리 시험 — Agent Task 턴 경로.
 *
 * 운영(v1.178.0, observe)에서 에이전트 작업 경로가 실제 400 을 받아 `tool_unsupported / requirement=optional / observed` 로 기록됐다.
 * 그 턴은 계획 없는 첫 행동 턴(도구 결과 0)이었고, 이제는 required(basis=first_action) 로 판정된다(사용자 결정 2026-12-13: 도구가 필요한
 * 작업이 도구를 한 번도 실행하지 않고 완료되면 안 된다). 여기서 실제 경로를 그대로 지나가게 한다:
 *   실제 role 해석기(resolveRoleClient — 사용자 매핑 + BYOK 키) → 실제 전송 경로 판정(role-transport: 직결 또는 역할 게이트웨이)
 *   → 실제 LLMClient·openai SDK → "자동 도구 선택을 켜지 않은 upstream" 대역의 HTTP 400 → 판정(agent-task/external-tool-routing)
 *   → 전환(role-client#switchToInternal) → 내부 LLMClient → 로컬 대역.
 * 바꾼 것은 저장소(매핑·키 조회)와 내부 모델 주소, 그리고 게이트웨이 시험의 환경 변수뿐이다.
 *
 * 작업의 도구 턴은 callAgentTurnWithBudget 으로 부른다(운영과 같이 토큰 훅은 마무리 턴에만 — 외부 무응답 감시가 켜져 있으면 감시 때문에 스트리밍,
 * 끄면 비스트리밍: EXT_TOOL_STREAM). 필수 여부와 근거는 그 안에서
 * 계획과 대화의 도구 결과 수로 정해진다. 스트리밍 요청의 400 은 chatTurnWithRoleFallback 에 토큰 훅을 주어 따로 본다.
 */
let mockLocalBaseURL = '';
let mockExternalBaseURL = '';
jest.mock('../../../config/external-providers', () => {
    const actual = jest.requireActual('../../../config/external-providers');
    const base = actual.EXTERNAL_PROVIDER_CATALOG.find((p: { sdkType: string }) => p.sdkType === 'openai-compatible');
    // 공급자 이름을 쓰지 않으려고 합성 provider 하나를 카탈로그에 더한다(형식은 기존 openai 호환 항목 그대로).
    // 기본 주소는 외부 대역 — 실제 공급자 주소가 어느 경로에도 남지 않고, 게이트웨이 판정이 "사용자 지정 주소" 로 보지 않는다
    const synth = { ...base, id: 'ext-synth', displayName: 'Synthetic', models: [], get defaultBaseUrl() { return mockExternalBaseURL; } };
    const catalog = [...actual.EXTERNAL_PROVIDER_CATALOG, synth];
    return { ...actual, EXTERNAL_PROVIDER_CATALOG: catalog, getProviderCatalogEntry: (id: string) => catalog.find((e: { id: string }) => e.id === id) };
});
jest.mock('../../../llm', () => {
    const actual = jest.requireActual('../../../llm');
    // 외부(주소를 받은) 클라이언트는 실제 createClient 그대로, 주소 없는 내부 클라이언트만 로컬 대역으로 — SDK 재시도만 끈다
    return { ...actual, createClient: (cfg: Record<string, unknown> = {}) => actual.createClient(cfg.baseUrl ? cfg : { ...cfg, baseUrl: mockLocalBaseURL, apiKey: 'fixture', quotaExempt: true, maxRetries: 0 }) };
});
jest.mock('../../../config/model-roles', () => ({ ...jest.requireActual('../../../config/model-roles'), getModelForRole: (role: string) => `local-${role}-model` }));
jest.mock('../../cost/cost-ledger-service', () => ({ ...jest.requireActual('../../cost/cost-ledger-service'), recordLlmCost: jest.fn() }));
const mockKeyUsage = jest.fn();
jest.mock('../../model-role-resolver', () => {
    const actual = jest.requireActual('../../model-role-resolver');
    // 실제 해석기(resolveRoleClient)에 저장소만 바꿔 넣는다 — agent 는 사용자 매핑의 외부 모델, 그 밖의 역할은 기본(로컬)
    return {
        ...actual,
        resolveRoleClientForUser: (role: string, userId?: string) => actual.resolveRoleClient(role, {
            userId,
            userMappingLookup: { getRoleModel: async (_u: string, r: string) => (r === 'agent' ? 'ext-synth:big-model' : null) },
            externalKeysRepo: {
                getByUserAndProvider: async () => ({ enabled: true, authMethod: 'api_key', baseUrl: mockExternalBaseURL }),
                decryptKey: async () => 'fixture-user-key',
                recordUsage: async (...a: unknown[]) => { mockKeyUsage(...a); },
            },
        }),
    };
});

import { chatTurnWithRoleFallback, initAgentRoleState, type AgentRoleState } from '../role-client';
import { callAgentTurnWithBudget } from '../turn-call';
import { resetToolEvidenceForTest, toolEvidenceSize } from '../../external-tool-evidence';
import { resetProviderRejectionsForTest } from '../../../llm/execution-policy';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import { resetConfig } from '../../../config';
import type { ChatMessage, ToolDefinition } from '../../../llm/types';
import {
    startAutoToolChoiceUpstream, badRequestBody, textReply, toolCallReply,
    AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE, OTHER_TOOL_400_MESSAGE, HTTP_BAD_REQUEST, type AutoToolChoiceUpstream,
} from '../../../__tests__/utils/auto-tool-choice-upstream';

const history = require('../../../utils/harness-history') as typeof import('../../../utils/harness-history');

const PROVIDER = 'ext-synth';
const EXT_MODEL = 'big-model';
const EXT_FULL_ID = `${PROVIDER}:${EXT_MODEL}`;
const USER = 'u1';
const TASK = 't1';
const READ = 'read_record';
const USER_KEY = 'fixture-user-key';
const MASTER_KEY = 'fixture-master';
const tools: ToolDefinition[] = [READ, 'send_report'].map((name) => ({
    type: 'function', function: { name, description: name, parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
}));
/** 첫 행동 턴 — 이 작업에 도구 결과가 아직 없다(운영 12:31:45 사례) */
const conversation: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: '레코드 7을 읽어 보고해 줘' }];
/** 도구 결과가 한 번 생긴 뒤의 대화 — first_action 이 풀리고 미완 단계가 없으면 optional(tool_history) */
const AFTER_TOOL: ChatMessage[] = [
    ...conversation,
    { role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'call_0', function: { name: READ, arguments: { id: '7' } } }] },
    { role: 'tool', content: '레코드 7: 정상', tool_name: READ, tool_call_id: 'call_0' },
];
/** 끝나지 않은 계획 단계 — 이 턴은 도구가 필수(required, pending_plan) */
const PENDING_PLAN = [{ status: 'completed' }, { status: 'not_started' }];

let external: AutoToolChoiceUpstream;
let local: AutoToolChoiceUpstream;
let gateway: AutoToolChoiceUpstream;

/**
 * 외부 도구 턴의 전송 — 외부 무응답 감시(TURN_EXTERNAL_STREAM_*)가 켜져 있으면 스트리밍이다. 실제 해석기가 만든 API 키 클라이언트(LLMClient)는
 * 청크 신호를 준다(reportsStreamChunks). 감시를 끄면(0) 종전처럼 비스트리밍.
 */
const EXT_TOOL_STREAM = AGENT_TASK_LIMITS.TURN_EXTERNAL_STREAM_IDLE_MS > 0 && AGENT_TASK_LIMITS.TURN_EXTERNAL_STREAM_FIRST_CHUNK_MS > 0;
/** 작업의 도구 턴 한 번 — 운영 AgentTaskService 가 부르는 것과 같은 진입점(호출 상한·무응답 감시 포함 — 감시가 켜지면 스트리밍) */
const toolTurn = (state: AgentRoleState, o: { plan?: ReadonlyArray<{ status: string }>; conv?: ChatMessage[] } = {}) => callAgentTurnWithBudget({
    roleState: state, conversation: o.conv ?? conversation, tools, signal: new AbortController().signal, taskId: TASK, userId: USER,
    totalTimeoutMs: AGENT_TASK_LIMITS.TOTAL_TIMEOUT_MS, elapsedActiveMs: 0, finalTurn: false, ...(o.plan ? { plan: o.plan } : {}),
}).then((r) => r.result);
/** 스트리밍 요청의 턴 — 토큰 훅을 주면 LLMClient 가 스트리밍으로 보낸다 */
const streamTurn = (state: AgentRoleState, toolRequirement: 'optional' | 'required') => chatTurnWithRoleFallback(state, {
    conversation, tools, signal: new AbortController().signal, taskId: TASK, userId: USER, onToken: () => undefined, toolRequirement,
});

async function externalState(via: 'direct' | 'gateway' = 'direct'): Promise<AgentRoleState> {
    const s = await initAgentRoleState(TASK, USER);
    // 실제 해석기가 만든 외부 상태 — 전송 경로별 판정 범위(키는 지문만)
    expect(s).toMatchObject({ external: true, fallbackDone: false, externalFullId: EXT_FULL_ID, toolScope: { owner: `user:${USER}`, via } });
    if (via === 'direct') expect(s.toolScope).toMatchObject({ endpoint: mockExternalBaseURL });
    return s;
}

let historySpy: jest.SpyInstance;
const ofStage = (stage: string) => historySpy.mock.calls.filter((c) => c[0] === stage).map((c) => c[1] as { taskId?: string; route?: Record<string, unknown> });
const routes = () => ofStage('tool_route').map((l) => l.route);

const ENV_KEYS = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK', 'LLM_GATEWAY_PROVIDERS', 'LLM_ROLE_GATEWAY_PROVIDERS', 'LLM_ROLE_GATEWAY_CANARY', 'LLM_BASE_URL', 'LLM_API_KEY'] as const;
const saved: Record<string, string | undefined> = {};
const policy = (mode: string | undefined, emptyFallback: 'true' | 'false' = 'false') => {
    if (mode === undefined) delete process.env.EXTERNAL_TOOL_POLICY; else process.env.EXTERNAL_TOOL_POLICY = mode;
    process.env.EXTERNAL_EMPTY_FALLBACK = emptyFallback;
};
/**
 * 게이트웨이 목록(LLM_GATEWAY_PROVIDERS) — 역할 호출도 채팅과 같은 이 목록 하나를 따른다. 게이트웨이 주소는 대역.
 * 폐기된 역할 전용 스위치는 운영 .env 에 남은 모양 그대로 둔다(빈 목록·다른 대상 카나리) — 읽지 않으므로 경로를 바꾸지 않는다.
 */
const roleGateway = (listed: boolean) => {
    process.env.LLM_GATEWAY_PROVIDERS = listed ? PROVIDER : '';
    process.env.LLM_ROLE_GATEWAY_PROVIDERS = '';
    process.env.LLM_ROLE_GATEWAY_CANARY = 'other:1';
    process.env.LLM_BASE_URL = gateway.fixture.baseURL.replace(/\/v1$/, ''); // LLMClient 가 /v1 을 붙인다
    process.env.LLM_API_KEY = MASTER_KEY;
    resetConfig();
};

beforeAll(async () => {
    external = await startAutoToolChoiceUpstream();
    local = await startAutoToolChoiceUpstream();
    gateway = await startAutoToolChoiceUpstream();
    mockExternalBaseURL = external.fixture.baseURL;
    mockLocalBaseURL = local.fixture.baseURL;
});
afterAll(async () => { await external.close(); await local.close(); await gateway.close(); });
beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    resetToolEvidenceForTest();
    resetProviderRejectionsForTest();
    external.reset({ mode: 'reject', reply: () => textReply('외부 텍스트') });
    local.reset({ mode: 'accept', reply: () => toolCallReply('call_l1', READ, { id: '7' }) });
    gateway.reset({ mode: 'reject', rejection: badRequestBody(AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE, 'gateway-wrapped'), reply: () => textReply('게이트웨이 텍스트') });
    mockKeyUsage.mockReset();
    historySpy = jest.spyOn(history, 'historyEvent');
});
afterEach(() => {
    historySpy.mockRestore();
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    resetConfig();
});

describe('4-a. 운영에서 본 경우 — 계획 없는 첫 행동 턴(도구 결과 0)은 required(first_action), 도구 턴 400', () => {
    it('enforce / false: 도구 없이 외부에 다시 묻지 않고 내부로 정확히 1회 전환 — 내부 모델이 같은 턴에서 도구를 부른다', async () => {
        policy('enforce');
        const state = await externalState();
        const out = await toolTurn(state);

        expect(out.tool_calls?.map((c) => c.function.name)).toEqual([READ]);
        expect(external.shapes).toEqual([{ stream: EXT_TOOL_STREAM,toolCount: tools.length, toolChoice: undefined, rejected: true }]);
        // 직결 — 사용자 키가 Authorization 으로 나간다(게이트웨이 경유가 아니다)
        expect(external.fixture.headers[0].authorization).toBe(`Bearer ${USER_KEY}`);
        expect(external.fixture.headers[0]['x-api-key']).toBeUndefined();
        expect(local.shapes).toEqual([{ stream: AGENT_TASK_LIMITS.TURN_STREAM_IDLE_MS > 0, toolCount: tools.length, toolChoice: undefined, rejected: false }]);
        expect(state).toMatchObject({ external: false, fallbackDone: true });
        expect(ofStage('tool_route')).toEqual([{ taskId: TASK, route: {
            path: 'agent', via: 'direct', requested: EXT_FULL_ID, served: 'local-llm:local-agent-model',
            reason: 'tool_unsupported', requirement: 'required', basis: 'first_action', switches: 1, outcome: 'switched',
        } }]);
        expect(ofStage('model_fallback')).toHaveLength(1);
    });

    it('대조 observe: 기록만 남기고 원래 400 을 그대로 던진다 — 기록은 required/first_action/observed, 외부 1회·로컬 0회', async () => {
        policy('observe');
        const state = await externalState();
        await expect(toolTurn(state)).rejects.toMatchObject({ status: HTTP_BAD_REQUEST, error: { message: AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE } });
        expect(external.shapes).toEqual([{ stream: EXT_TOOL_STREAM,toolCount: tools.length, toolChoice: undefined, rejected: true }]);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toEqual([{
            path: 'agent', via: 'direct', requested: EXT_FULL_ID, reason: 'tool_unsupported', requirement: 'required', basis: 'first_action',
            decision: 'local', switches: 0, outcome: 'observed', latencyMs: expect.any(Number),
        }]);
        expect(state).toMatchObject({ external: true, fallbackDone: false });
    });

    it('대조 off: 기록·판정 저장 없이 원래 400', async () => {
        policy(undefined);
        const state = await externalState();
        await expect(toolTurn(state)).rejects.toMatchObject({ status: HTTP_BAD_REQUEST });
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(0);
    });

    it('대조: enforce 라도 문구가 다른 도구 요청 400 은 전환·재시도 0회(첫 행동 턴이라도)', async () => {
        policy('enforce');
        external.rejection = badRequestBody(OTHER_TOOL_400_MESSAGE);
        const state = await externalState();
        await expect(toolTurn(state)).rejects.toMatchObject({ status: HTTP_BAD_REQUEST });
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toHaveLength(0);
        expect(ofStage('model_fallback')).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(0);
    });
});

describe('4-a2. 도구 결과가 생긴 뒤(first_action 해제, 미완 단계 없음)는 optional(tool_history) — 현행 동작 고정', () => {
    beforeEach(() => policy('enforce'));

    it('enforce / false: 같은 외부 모델로 도구 없이 한 번 다시 — 내부 전환 0회, 외부 2회', async () => {
        const state = await externalState();
        const out = await toolTurn(state, { conv: AFTER_TOOL });

        expect(out.content).toBe('외부 텍스트');
        expect(out.tool_calls ?? []).toHaveLength(0);
        expect(external.shapes).toEqual([
            { stream: EXT_TOOL_STREAM,toolCount: tools.length, toolChoice: undefined, rejected: true },
            { stream: EXT_TOOL_STREAM,toolCount: 0, toolChoice: undefined, rejected: false },
        ]);
        expect(local.shapes).toHaveLength(0);
        expect(state).toMatchObject({ external: true, fallbackDone: false });
        expect(ofStage('tool_route')).toEqual([{ taskId: TASK, route: {
            path: 'agent', via: 'direct', requested: EXT_FULL_ID, reason: 'tool_unsupported', requirement: 'optional', basis: 'tool_history',
            switches: 0, outcome: 'text-only', latencyMs: expect.any(Number),
        } }]);
        expect(ofStage('model_fallback')).toHaveLength(0);
    });

    it('같은 작업의 다음 optional 턴은 보내기 전에 도구를 뺀다 — 400 은 작업당 1회', async () => {
        const state = await externalState();
        await toolTurn(state, { conv: AFTER_TOOL });
        await toolTurn(state, { conv: AFTER_TOOL });

        expect(external.rejectedCount()).toBe(1);
        expect(external.shapes.slice(2)).toEqual([{ stream: EXT_TOOL_STREAM,toolCount: 0, toolChoice: undefined, rejected: false }]);
        expect(local.shapes).toHaveLength(0);
        expect(routes().map((r) => r?.outcome)).toEqual(['text-only', 'text-only']);
    });

    it('판정이 남은 같은 범위에서 첫 행동 턴(도구 결과 0)이 오면 보내기 전에 내부로 전환한다 — 외부 요청 0', async () => {
        const first = await externalState();
        await toolTurn(first, { conv: AFTER_TOOL }); // 미지원 관찰을 남긴다(400 1회)
        external.reset({ mode: 'reject', reply: () => textReply('외부 텍스트') });
        const next = await externalState(); // 같은 사용자·키·경로의 새 작업
        const out = await toolTurn(next);

        expect(out.tool_calls?.map((c) => c.function.name)).toEqual([READ]);
        expect(external.shapes).toHaveLength(0);
        expect(local.shapes).toHaveLength(1);
        expect(routes().at(-1)).toMatchObject({ requirement: 'required', basis: 'first_action', switches: 1, outcome: 'switched' });
    });
});

describe('4-b. 필수 도구 턴(끝나지 않은 계획 단계) — 작업당 내부 전환 1회', () => {
    beforeEach(() => policy('enforce'));

    it('enforce / false: 400 → 내부로 정확히 1회 전환해 같은 턴을 끝낸다 — 외부 재호출 0', async () => {
        const state = await externalState();
        const out = await toolTurn(state, { plan: PENDING_PLAN, conv: AFTER_TOOL });

        expect(out.tool_calls?.map((c) => c.function.name)).toEqual([READ]);
        expect(external.shapes).toEqual([{ stream: EXT_TOOL_STREAM,toolCount: tools.length, toolChoice: undefined, rejected: true }]);
        // 내부 모델은 같은 대화·같은 도구로 — 무응답 감시가 켜져 스트리밍으로 보낸다
        expect(local.shapes).toEqual([{ stream: AGENT_TASK_LIMITS.TURN_STREAM_IDLE_MS > 0, toolCount: tools.length, toolChoice: undefined, rejected: false }]);
        expect(local.fixture.requests[0].messages).toEqual(external.fixture.requests[0].messages);
        expect(state).toMatchObject({ external: false, fallbackDone: true, toolScope: undefined, externalFullId: undefined });
        // 도구 결과가 있어도 미완 단계가 먼저 — 근거는 pending_plan
        expect(ofStage('tool_route')).toEqual([{ taskId: TASK, route: {
            path: 'agent', via: 'direct', requested: EXT_FULL_ID, served: 'local-llm:local-agent-model',
            reason: 'tool_unsupported', requirement: 'required', basis: 'pending_plan', switches: 1, outcome: 'switched',
        } }]);
        expect(ofStage('model_fallback')).toHaveLength(1);
    });

    it('같은 작업의 다음 턴은 내부 모델로 바로 간다 — 외부 요청·전환 기록이 늘지 않는다', async () => {
        const state = await externalState();
        await toolTurn(state, { plan: PENDING_PLAN });
        await toolTurn(state, { plan: PENDING_PLAN });
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(2);
        expect(routes()).toHaveLength(1);
        expect(ofStage('model_fallback')).toHaveLength(1);
    });

    it('두 번째 400(내부 모델도 자동 도구 선택을 켜지 않음)에는 다시 전환하지 않고 그 오류로 끝난다', async () => {
        local.mode = 'reject';
        const state = await externalState();
        await expect(toolTurn(state, { plan: PENDING_PLAN })).rejects.toMatchObject({ status: HTTP_BAD_REQUEST, error: { message: AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE } });
        expect(external.shapes.map((s) => s.rejected)).toEqual([true]);
        expect(local.shapes.map((s) => s.rejected)).toEqual([true]);
        expect(routes()).toEqual([expect.objectContaining({ outcome: 'switched', switches: 1 })]);
        expect(ofStage('model_fallback')).toHaveLength(1);
        expect(state).toMatchObject({ external: false, fallbackDone: true });

        // 같은 작업의 다음 턴도 내부에서 같은 400 — 외부로 되돌아가거나 다시 전환하지 않는다
        await expect(toolTurn(state, { plan: PENDING_PLAN })).rejects.toMatchObject({ status: HTTP_BAD_REQUEST });
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(2);
        expect(routes()).toHaveLength(1);
    });
});

describe('스트리밍 요청의 같은 400 — LLMClient 스트림 경로에서도 판정이 같다', () => {
    it('enforce / 필수: 스트리밍 400 → 내부 1회 전환', async () => {
        policy('enforce');
        const state = await externalState();
        const out = await streamTurn(state, 'required');
        expect(out.tool_calls?.map((c) => c.function.name)).toEqual([READ]);
        expect(external.shapes).toEqual([{ stream: true, toolCount: tools.length, toolChoice: undefined, rejected: true }]);
        expect(local.shapes).toEqual([{ stream: true, toolCount: tools.length, toolChoice: undefined, rejected: false }]);
        expect(routes()).toEqual([expect.objectContaining({ reason: 'tool_unsupported', requirement: 'required', switches: 1, outcome: 'switched' })]);
    });

    it('enforce / 선택적: 스트리밍 400 → 도구 없이 같은 모델로 한 번 다시', async () => {
        policy('enforce');
        const state = await externalState();
        await expect(streamTurn(state, 'optional')).resolves.toMatchObject({ content: '외부 텍스트' });
        expect(external.shapes).toEqual([
            { stream: true, toolCount: tools.length, toolChoice: undefined, rejected: true },
            { stream: true, toolCount: 0, toolChoice: undefined, rejected: false },
        ]);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toEqual([expect.objectContaining({ requirement: 'optional', switches: 0, outcome: 'text-only' })]);
    });

    it('observe: 스트리밍 400 도 observed 로만 남고 원래 오류', async () => {
        policy('observe');
        const state = await externalState();
        await expect(streamTurn(state, 'required')).rejects.toMatchObject({ status: HTTP_BAD_REQUEST });
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toEqual([expect.objectContaining({ requirement: 'required', switches: 0, outcome: 'observed' })]);
    });
});

describe('3. 역할 호출의 게이트웨이 경유(LLM_GATEWAY_PROVIDERS) — 게이트웨이가 감싼 400 도 판정·전환이 같다', () => {
    beforeEach(() => policy('enforce'));

    it('게이트웨이 경유 첫 행동 턴 400 → 내부 1회 전환, 기록에 via=gateway·basis=first_action', async () => {
        roleGateway(true);
        const state = await externalState('gateway');
        const out = await toolTurn(state);

        expect(out.tool_calls?.map((c) => c.function.name)).toEqual([READ]);
        // 게이트웨이로 1회만 — 직결 주소로는 보내지 않고, 게이트웨이 거절 뒤 직결로 다시 보내지도 않는다
        expect(gateway.shapes).toEqual([{ stream: EXT_TOOL_STREAM,toolCount: tools.length, toolChoice: undefined, rejected: true }]);
        expect(external.shapes).toHaveLength(0);
        // 게이트웨이 인증은 마스터키, 공급사(사용자) 키는 x-api-key 로만. 전송 모델명에만 공급사 접두어
        expect(gateway.fixture.headers[0]).toMatchObject({ authorization: `Bearer ${MASTER_KEY}`, 'x-api-key': USER_KEY });
        expect(gateway.fixture.requests[0].model).toBe(`${PROVIDER}/${EXT_MODEL}`);
        expect(local.shapes).toHaveLength(1);
        expect(ofStage('tool_route')).toEqual([{ taskId: TASK, route: {
            path: 'agent', via: 'gateway', requested: EXT_FULL_ID, served: 'local-llm:local-agent-model',
            reason: 'tool_unsupported', requirement: 'required', basis: 'first_action', switches: 1, outcome: 'switched',
        } }]);
        // 기록에 키·마스터키가 없다
        const raw = JSON.stringify(historySpy.mock.calls);
        for (const secret of [USER_KEY, MASTER_KEY]) expect(raw).not.toContain(secret);
    });

    it('게이트웨이 경유 observe: 감싼 원래 400 을 그대로 던지고 observed(via=gateway) 로만 남긴다', async () => {
        policy('observe');
        roleGateway(true);
        const state = await externalState('gateway');
        await expect(toolTurn(state)).rejects.toMatchObject({ status: HTTP_BAD_REQUEST, error: { message: expect.stringContaining(AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE) } });
        expect(gateway.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toEqual([expect.objectContaining({ via: 'gateway', requirement: 'required', basis: 'first_action', switches: 0, outcome: 'observed' })]);
    });

    it('대조: 게이트웨이 목록에서 뺀 공급사(원복)는 직결 — 게이트웨이 요청 0', async () => {
        roleGateway(false);
        const state = await externalState('direct');
        await toolTurn(state);
        expect(gateway.shapes).toHaveLength(0);
        expect(external.shapes).toHaveLength(1);
        expect(external.fixture.headers[0].authorization).toBe(`Bearer ${USER_KEY}`);
        expect(routes()).toEqual([expect.objectContaining({ via: 'direct', basis: 'first_action', outcome: 'switched' })]);
    });
});

describe('6. 400 이 아닌 확정된 빈 stop 과 구분', () => {
    beforeEach(() => { external.mode = 'empty-stop'; });

    it('enforce / EXTERNAL_EMPTY_FALLBACK=false: 필수 턴의 빈 stop 은 전환하지 않고 그대로 돌려준다(기존 빈 응답 유도에 맡김)', async () => {
        policy('enforce', 'false');
        const state = await externalState();
        const out = await toolTurn(state, { plan: PENDING_PLAN });
        expect(out.content ?? '').toBe('');
        expect(out.tool_calls ?? []).toHaveLength(0);
        expect(external.shapes).toEqual([{ stream: EXT_TOOL_STREAM,toolCount: tools.length, toolChoice: undefined, rejected: false }]);
        expect(local.shapes).toHaveLength(0);
        expect(state).toMatchObject({ external: true, fallbackDone: false });
        expect(routes()).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(0);
    });

    it('대조: EXTERNAL_EMPTY_FALLBACK=true 면 같은 빈 stop 이 empty_tool_turn 으로 1회 전환된다', async () => {
        policy('enforce', 'true');
        const state = await externalState();
        await toolTurn(state, { plan: PENDING_PLAN });
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(1);
        expect(routes()).toEqual([expect.objectContaining({ reason: 'empty_tool_turn', requirement: 'required', basis: 'pending_plan', switches: 1, outcome: 'switched' })]);
    });
});
