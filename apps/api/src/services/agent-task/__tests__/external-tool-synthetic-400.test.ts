/**
 * 외부 도구 판정(하네스 P1) 합성 400 격리 시험 — Agent Task 턴 경로.
 *
 * 운영(v1.178.0, observe)에서 에이전트 작업 경로가 실제 400 을 받아 `tool_unsupported / requirement=optional / observed` 로 기록됐다.
 * enforce 의 동작은 실제 호출 경로로 확인된 적이 없어, 여기서 그 경로를 그대로 지나가게 한다:
 *   실제 role 해석기(resolveRoleClient — 사용자 매핑 + BYOK 키, 직결) → 실제 LLMClient·openai SDK → "자동 도구 선택을 켜지 않은 upstream"
 *   대역의 HTTP 400 → 판정(agent-task/external-tool-routing) → 전환(role-client#switchToInternal) → 내부 LLMClient → 로컬 대역.
 * 바꾼 것은 저장소(매핑·키 조회)와 내부 모델 주소뿐이다. 판정 함수만 부르는 단위 시험·클라이언트를 가짜 함수로 바꾼 시험과 겹치지 않는다.
 *
 * 작업의 도구 턴은 callAgentTurnWithBudget 으로 부른다(운영과 같이 비스트리밍 — 토큰 훅은 마무리 턴에만). 스트리밍 요청의 400 은
 * chatTurnWithRoleFallback 에 토큰 훅을 주어 따로 본다.
 */
jest.mock('../../../config/external-providers', () => {
    const actual = jest.requireActual('../../../config/external-providers');
    const base = actual.EXTERNAL_PROVIDER_CATALOG.find((p: { sdkType: string }) => p.sdkType === 'openai-compatible');
    // 공급자 이름을 쓰지 않으려고 합성 provider 하나를 카탈로그에 더한다(형식은 기존 openai 호환 항목 그대로)
    return { ...actual, EXTERNAL_PROVIDER_CATALOG: [...actual.EXTERNAL_PROVIDER_CATALOG, { ...base, id: 'ext-synth', displayName: 'Synthetic', models: [] }] };
});
let mockLocalBaseURL = '';
jest.mock('../../../llm', () => {
    const actual = jest.requireActual('../../../llm');
    // 외부(주소를 받은) 클라이언트는 실제 createClient 그대로, 주소 없는 내부 클라이언트만 로컬 대역으로 — SDK 재시도만 끈다
    return { ...actual, createClient: (cfg: Record<string, unknown> = {}) => actual.createClient(cfg.baseUrl ? cfg : { ...cfg, baseUrl: mockLocalBaseURL, apiKey: 'fixture', quotaExempt: true, maxRetries: 0 }) };
});
jest.mock('../../../config/model-roles', () => ({ ...jest.requireActual('../../../config/model-roles'), getModelForRole: (role: string) => `local-${role}-model` }));
jest.mock('../../cost/cost-ledger-service', () => ({ ...jest.requireActual('../../cost/cost-ledger-service'), recordLlmCost: jest.fn() }));
let mockExternalBaseURL = '';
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
import type { ChatMessage, ToolDefinition } from '../../../llm/types';
import {
    startAutoToolChoiceUpstream, badRequestBody, textReply, toolCallReply,
    AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE, OTHER_TOOL_400_MESSAGE, HTTP_BAD_REQUEST, type AutoToolChoiceUpstream,
} from '../../../__tests__/utils/auto-tool-choice-upstream';

const history = require('../../../utils/harness-history') as typeof import('../../../utils/harness-history');

const EXT_FULL_ID = 'ext-synth:big-model';
const USER = 'u1';
const TASK = 't1';
const READ = 'read_record';
const tools: ToolDefinition[] = [READ, 'send_report'].map((name) => ({
    type: 'function', function: { name, description: name, parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
}));
const conversation: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: '레코드 7을 읽어 보고해 줘' }];
/** 끝나지 않은 계획 단계 — 이 턴은 도구가 필수(required) */
const PENDING_PLAN = [{ status: 'completed' }, { status: 'not_started' }];

let external: AutoToolChoiceUpstream;
let local: AutoToolChoiceUpstream;

/** 작업의 도구 턴 한 번 — 운영 AgentTaskService 가 부르는 것과 같은 진입점(비스트리밍, 호출 상한·무응답 감시 포함) */
const toolTurn = (state: AgentRoleState, plan?: ReadonlyArray<{ status: string }>) => callAgentTurnWithBudget({
    roleState: state, conversation, tools, signal: new AbortController().signal, taskId: TASK, userId: USER,
    totalTimeoutMs: AGENT_TASK_LIMITS.TOTAL_TIMEOUT_MS, elapsedActiveMs: 0, finalTurn: false, ...(plan ? { plan } : {}),
}).then((r) => r.result);
/** 스트리밍 요청의 턴 — 토큰 훅을 주면 LLMClient 가 스트리밍으로 보낸다 */
const streamTurn = (state: AgentRoleState, toolRequirement: 'optional' | 'required') => chatTurnWithRoleFallback(state, {
    conversation, tools, signal: new AbortController().signal, taskId: TASK, userId: USER, onToken: () => undefined, toolRequirement,
});

async function externalState(): Promise<AgentRoleState> {
    const s = await initAgentRoleState(TASK, USER);
    // 실제 해석기가 만든 외부 상태 — 직결 경로의 판정 범위(키는 지문만)
    expect(s).toMatchObject({ external: true, fallbackDone: false, externalFullId: EXT_FULL_ID, toolScope: { owner: `user:${USER}`, via: 'direct', endpoint: mockExternalBaseURL } });
    return s;
}

let historySpy: jest.SpyInstance;
const ofStage = (stage: string) => historySpy.mock.calls.filter((c) => c[0] === stage).map((c) => c[1] as { taskId?: string; route?: Record<string, unknown> });
const routes = () => ofStage('tool_route').map((l) => l.route);

const ENV_KEYS = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK'] as const;
const saved: Record<string, string | undefined> = {};
const policy = (mode: string | undefined, emptyFallback: 'true' | 'false' = 'false') => {
    if (mode === undefined) delete process.env.EXTERNAL_TOOL_POLICY; else process.env.EXTERNAL_TOOL_POLICY = mode;
    process.env.EXTERNAL_EMPTY_FALLBACK = emptyFallback;
};

beforeAll(async () => {
    external = await startAutoToolChoiceUpstream();
    local = await startAutoToolChoiceUpstream();
    mockExternalBaseURL = external.fixture.baseURL;
    mockLocalBaseURL = local.fixture.baseURL;
});
afterAll(async () => { await external.close(); await local.close(); });
beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    resetToolEvidenceForTest();
    resetProviderRejectionsForTest();
    external.reset({ mode: 'reject', reply: () => textReply('외부 텍스트') });
    local.reset({ mode: 'accept', reply: () => toolCallReply('call_l1', READ, { id: '7' }) });
    mockKeyUsage.mockReset();
    historySpy = jest.spyOn(history, 'historyEvent');
});
afterEach(() => {
    historySpy.mockRestore();
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

describe('4-a. 운영에서 본 경우 — 계획 없는 도구 턴(optional), 비스트리밍 400', () => {
    it('enforce / false: 같은 외부 모델로 도구 없이 한 번 다시 — 내부 전환 0회, 외부 2회', async () => {
        policy('enforce');
        const state = await externalState();
        const out = await toolTurn(state);

        expect(out.content).toBe('외부 텍스트');
        expect(out.tool_calls ?? []).toHaveLength(0);
        expect(external.shapes).toEqual([
            { stream: false, toolCount: tools.length, toolChoice: undefined, rejected: true },
            { stream: false, toolCount: 0, toolChoice: undefined, rejected: false },
        ]);
        // 직결 — 사용자 키가 Authorization 으로 나간다(게이트웨이 경유가 아니다)
        expect(external.fixture.headers[0].authorization).toBe('Bearer fixture-user-key');
        expect(local.shapes).toHaveLength(0);
        expect(state).toMatchObject({ external: true, fallbackDone: false });
        expect(ofStage('tool_route')).toEqual([{ taskId: TASK, route: {
            path: 'agent', requested: EXT_FULL_ID, reason: 'tool_unsupported', requirement: 'optional', switches: 0, outcome: 'text-only', latencyMs: expect.any(Number),
        } }]);
        expect(ofStage('model_fallback')).toHaveLength(0);
    });

    it('enforce / false: 같은 작업의 다음 도구 턴은 보내기 전에 도구를 뺀다 — 400 은 작업당 1회', async () => {
        policy('enforce');
        const state = await externalState();
        await toolTurn(state);
        await toolTurn(state);

        expect(external.rejectedCount()).toBe(1);
        expect(external.shapes.slice(2)).toEqual([{ stream: false, toolCount: 0, toolChoice: undefined, rejected: false }]);
        expect(local.shapes).toHaveLength(0);
        expect(routes().map((r) => r?.outcome)).toEqual(['text-only', 'text-only']);
    });

    it('대조 observe: 운영 기록과 같은 필드로 남기고 원래 400 을 그대로 던진다 — 외부 1회·로컬 0회', async () => {
        policy('observe');
        const state = await externalState();
        await expect(toolTurn(state)).rejects.toMatchObject({ status: HTTP_BAD_REQUEST, error: { message: AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE } });
        expect(external.shapes).toEqual([{ stream: false, toolCount: tools.length, toolChoice: undefined, rejected: true }]);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toEqual([{ path: 'agent', requested: EXT_FULL_ID, reason: 'tool_unsupported', requirement: 'optional', switches: 0, outcome: 'observed', latencyMs: expect.any(Number) }]);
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

    it('대조: enforce 라도 문구가 다른 도구 요청 400 은 전환·재시도 0회', async () => {
        policy('enforce');
        external.rejection = badRequestBody(OTHER_TOOL_400_MESSAGE);
        const state = await externalState();
        await expect(toolTurn(state, PENDING_PLAN)).rejects.toMatchObject({ status: HTTP_BAD_REQUEST });
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(0);
        expect(routes()).toHaveLength(0);
        expect(ofStage('model_fallback')).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(0);
    });
});

describe('4-b. 필수 도구 턴(끝나지 않은 계획 단계) — 작업당 내부 전환 1회', () => {
    beforeEach(() => policy('enforce'));

    it('enforce / false: 400 → 내부로 정확히 1회 전환해 같은 턴을 끝낸다 — 외부 재호출 0', async () => {
        const state = await externalState();
        const out = await toolTurn(state, PENDING_PLAN);

        expect(out.tool_calls?.map((c) => c.function.name)).toEqual([READ]);
        expect(external.shapes).toEqual([{ stream: false, toolCount: tools.length, toolChoice: undefined, rejected: true }]);
        // 내부 모델은 같은 대화·같은 도구로 — 무응답 감시가 켜져 스트리밍으로 보낸다
        expect(local.shapes).toEqual([{ stream: AGENT_TASK_LIMITS.TURN_STREAM_IDLE_MS > 0, toolCount: tools.length, toolChoice: undefined, rejected: false }]);
        expect(local.fixture.requests[0].messages).toEqual(external.fixture.requests[0].messages);
        expect(state).toMatchObject({ external: false, fallbackDone: true, toolScope: undefined, externalFullId: undefined });
        expect(ofStage('tool_route')).toEqual([{ taskId: TASK, route: {
            path: 'agent', requested: EXT_FULL_ID, served: 'local-llm:local-agent-model', reason: 'tool_unsupported', requirement: 'required', switches: 1, outcome: 'switched',
        } }]);
        expect(ofStage('model_fallback')).toHaveLength(1);
    });

    it('같은 작업의 다음 턴은 내부 모델로 바로 간다 — 외부 요청·전환 기록이 늘지 않는다', async () => {
        const state = await externalState();
        await toolTurn(state, PENDING_PLAN);
        await toolTurn(state, PENDING_PLAN);
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(2);
        expect(routes()).toHaveLength(1);
        expect(ofStage('model_fallback')).toHaveLength(1);
    });

    it('두 번째 400(내부 모델도 자동 도구 선택을 켜지 않음)에는 다시 전환하지 않고 그 오류로 끝난다', async () => {
        local.mode = 'reject';
        const state = await externalState();
        await expect(toolTurn(state, PENDING_PLAN)).rejects.toMatchObject({ status: HTTP_BAD_REQUEST, error: { message: AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE } });
        expect(external.shapes.map((s) => s.rejected)).toEqual([true]);
        expect(local.shapes.map((s) => s.rejected)).toEqual([true]);
        expect(routes()).toEqual([expect.objectContaining({ outcome: 'switched', switches: 1 })]);
        expect(ofStage('model_fallback')).toHaveLength(1);
        expect(state).toMatchObject({ external: false, fallbackDone: true });

        // 같은 작업의 다음 턴도 내부에서 같은 400 — 외부로 되돌아가거나 다시 전환하지 않는다
        await expect(toolTurn(state, PENDING_PLAN)).rejects.toMatchObject({ status: HTTP_BAD_REQUEST });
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

describe('6. 400 이 아닌 확정된 빈 stop 과 구분', () => {
    beforeEach(() => { external.mode = 'empty-stop'; });

    it('enforce / EXTERNAL_EMPTY_FALLBACK=false: 필수 턴의 빈 stop 은 전환하지 않고 그대로 돌려준다(기존 빈 응답 유도에 맡김)', async () => {
        policy('enforce', 'false');
        const state = await externalState();
        const out = await toolTurn(state, PENDING_PLAN);
        expect(out.content ?? '').toBe('');
        expect(out.tool_calls ?? []).toHaveLength(0);
        expect(external.shapes).toEqual([{ stream: false, toolCount: tools.length, toolChoice: undefined, rejected: false }]);
        expect(local.shapes).toHaveLength(0);
        expect(state).toMatchObject({ external: true, fallbackDone: false });
        expect(routes()).toHaveLength(0);
        expect(toolEvidenceSize()).toBe(0);
    });

    it('대조: EXTERNAL_EMPTY_FALLBACK=true 면 같은 빈 stop 이 empty_tool_turn 으로 1회 전환된다', async () => {
        policy('enforce', 'true');
        const state = await externalState();
        await toolTurn(state, PENDING_PLAN);
        expect(external.shapes).toHaveLength(1);
        expect(local.shapes).toHaveLength(1);
        expect(routes()).toEqual([expect.objectContaining({ reason: 'empty_tool_turn', requirement: 'required', switches: 1, outcome: 'switched' })]);
    });
});
