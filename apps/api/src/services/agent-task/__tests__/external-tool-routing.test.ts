/**
 * Agent Task 경로의 외부 도구 판정·전환(하네스 P1 작업 4) — role-client#chatTurnWithRoleFallback.
 * 공급자 이름은 쓰지 않는다(특정 공급자 하드코딩 금지). 오류는 openai SDK 원본(APIError) 형태로 만든다.
 * R7(내부 전용)·R9(전환 제외)·R10(대화 보존)·R11(작업 격리)·R12(작업당 1회·재귀 0)·R13(off·observe).
 */
jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return { ...actual, AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, TURN_RETRY_MAX: 0, TURN_RETRY_BACKOFF_MS: 1 } };
});
const localChat = jest.fn();
const createClient = jest.fn(() => ({ derive: () => ({ chat: localChat }) }));
jest.mock('../../../llm', () => ({ createClient: (...a: unknown[]) => (createClient as (...x: unknown[]) => unknown)(...a) }));
const resolveRoleClientForUser = jest.fn();
jest.mock('../../model-role-resolver', () => ({ resolveRoleClientForUser: (...a: unknown[]) => resolveRoleClientForUser(...a) }));
jest.mock('../../../config/model-roles', () => ({ getModelForRole: (role: string) => `local-${role}-model` }));
const logs: string[] = [];
const mockLogger = { info: jest.fn((m: string) => { logs.push(String(m)); }), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../../utils/logger', () => ({ createLogger: () => mockLogger }));

import { APIError } from 'openai';
import { chatTurnWithRoleFallback, initAgentRoleState, type AgentRoleState } from '../role-client';
import { agentToolRequirement, agentToolRequirementOf, countToolResults } from '../external-tool-routing';
import { isConfirmedEmptyToolTurn } from '../turn-guards';
import { CHAT_COMPLETIONS_PATH, keyRefOf, observe, resetToolEvidenceForTest, toolEvidenceSize, type ToolScopeBase } from '../../external-tool-evidence';
import type { LLMClient } from '../../../llm';
import type { ChatMessage, ToolDefinition } from '../../../llm/types';

const AUTO_400 = { error: { message: '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set', type: 'BadRequestError', code: 400 } };
const VISION_400 = { error: { message: 'image input is not supported by this model', type: 'BadRequestError', code: 400 } };
const apiError = (status: number, body: Record<string, unknown>) => APIError.generate(status, body, undefined, new Headers());
const tool: ToolDefinition = { type: 'function', function: { name: 'read_record', description: 'x', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } };
const ok = (content = 'ok') => ({ role: 'assistant', content, metrics: { finish_reason: 'stop' } });
const emptyStop = (finish = 'stop') => ({ role: 'assistant', content: '', metrics: { finish_reason: finish } });

const scopeFor = (userId = 'u1'): ToolScopeBase => ({ owner: `user:${userId}`, keyRef: keyRefOf({ key: `key-${userId}` }), fullId: 'ext-a:big', endpoint: 'https://api.example.com/v1', pathVersion: CHAT_COMPLETIONS_PATH, via: 'direct' });

function externalState(impls: Array<() => unknown>, opts: { userId?: string; fallbackDone?: boolean } = {}): { state: AgentRoleState; chat: jest.Mock } {
    let i = 0;
    const chat = jest.fn(async () => impls[Math.min(i++, impls.length - 1)]());
    const client = { derive: () => ({ chat }) } as unknown as LLMClient;
    return { state: { client, external: true, fallbackDone: opts.fallbackDone ?? false, toolScope: scopeFor(opts.userId), externalFullId: 'ext-a:big' }, chat };
}

const conversation: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: '레코드 7을 읽어 줘' }];
const params = (extra: Record<string, unknown> = {}) => ({ conversation, tools: [tool], signal: new AbortController().signal, taskId: 't1', userId: 'u1', ...extra });
const sentTools = (chat: jest.Mock, n: number) => (chat.mock.calls[n] as unknown[])[3] as { tools: ToolDefinition[] };

const ENV = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_EMPTY_FALLBACK'] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
    for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
    resetToolEvidenceForTest();
    jest.clearAllMocks();
    logs.length = 0;
    localChat.mockReset().mockResolvedValue(ok('내부 답'));
});
afterEach(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe('agentToolRequirement — 도구 목록 길이가 아니라 미완 계획 단계', () => {
    it('마무리 턴·도구 없음은 none, 미완 단계가 있으면 required, 그 밖엔 optional', () => {
        expect(agentToolRequirement({ finalTurn: true, toolCount: 5, plan: [{ status: 'in_progress' }] })).toBe('none');
        expect(agentToolRequirement({ finalTurn: false, toolCount: 0, plan: [{ status: 'in_progress' }] })).toBe('none');
        expect(agentToolRequirement({ finalTurn: false, toolCount: 9 })).toBe('optional');
        expect(agentToolRequirement({ finalTurn: false, toolCount: 1, plan: [{ status: 'completed' }, { status: 'blocked' }] })).toBe('optional');
        expect(agentToolRequirement({ finalTurn: false, toolCount: 1, plan: [{ status: 'completed' }, { status: 'not_started' }] })).toBe('required');
    });

    it('확정된 빈 stop 은 stop·본문/도구/추론 없음일 때만', () => {
        expect(isConfirmedEmptyToolTurn(emptyStop())).toBe(true);
        expect(isConfirmedEmptyToolTurn(emptyStop('length'))).toBe(false);
        expect(isConfirmedEmptyToolTurn({ content: '' })).toBe(false); // 종료 사유 미상
        expect(isConfirmedEmptyToolTurn({ ...emptyStop(), thinking: '생각' })).toBe(false);
    });
});

describe('R13 — off·observe 는 기존 호출 순서', () => {
    it('off(기본): 자동 도구 선택 400 은 기존대로 오류 — 전환 0회, 기록 0건', async () => {
        const { state, chat } = externalState([() => { throw apiError(400, AUTO_400); }]);
        await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }))).rejects.toMatchObject({ status: 400 });
        expect(chat).toHaveBeenCalledTimes(1);
        expect(createClient).not.toHaveBeenCalled();
        expect(state.external).toBe(true);
        expect(toolEvidenceSize()).toBe(0);
    });

    it('observe: 판정만 기록하고 흐름은 같다', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        const { state, chat } = externalState([() => { throw apiError(400, AUTO_400); }]);
        await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }))).rejects.toMatchObject({ status: 400 });
        expect(chat).toHaveBeenCalledTimes(1);
        expect(createClient).not.toHaveBeenCalled();
        expect(toolEvidenceSize()).toBe(1);
    });
});

describe('enforce — 자동 도구 선택 거절', () => {
    beforeEach(() => { process.env.EXTERNAL_TOOL_POLICY = 'enforce'; });

    it('필수 턴: 같은 대화·도구로 내부 모델에 한 번 전환해 같은 턴을 끝낸다(외부 상태 해제, 이력 기록)', async () => {
        const { state, chat } = externalState([() => { throw apiError(400, AUTO_400); }]);
        const out = await chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }));
        expect(out.content).toBe('내부 답');
        expect(chat).toHaveBeenCalledTimes(1);
        expect(createClient).toHaveBeenCalledTimes(1);
        expect(localChat).toHaveBeenCalledTimes(1);
        expect(localChat.mock.calls[0][0]).toBe(conversation); // R10: 같은 대화(저널) 그대로
        expect((localChat.mock.calls[0][3] as { tools: ToolDefinition[] }).tools).toEqual([tool]);
        expect(state).toMatchObject({ external: false, fallbackDone: true, toolScope: undefined, externalFullId: undefined });
        const rec = logs.map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return null; } }).find((r) => r?.stage === 'tool_route');
        expect(rec).toMatchObject({ taskId: 't1', route: { path: 'agent', via: 'direct', requested: 'ext-a:big', served: 'local-llm:local-agent-model', reason: 'tool_unsupported', requirement: 'required', switches: 1 } });
        expect(JSON.stringify(rec)).not.toContain('key-u1');
    });

    it('선택적 턴: 같은 외부 모델로 도구 없이 한 번 다시 — 내부 전환 0회', async () => {
        const { state, chat } = externalState([() => { throw apiError(400, AUTO_400); }, () => ok('외부 텍스트')]);
        const out = await chatTurnWithRoleFallback(state, params({ toolRequirement: 'optional' }));
        expect(out.content).toBe('외부 텍스트');
        expect(chat).toHaveBeenCalledTimes(2);
        expect(sentTools(chat, 0).tools).toEqual([tool]);
        expect(sentTools(chat, 1).tools).toEqual([]);
        expect(createClient).not.toHaveBeenCalled();
    });

    it('확인된 미지원은 보내기 전에 전환한다 — 외부 호출 0회', async () => {
        observe({ ...scopeFor(), stream: false, choice: 'implicit-auto' }, 'unsupported', Date.now());
        const { state, chat } = externalState([() => ok('외부')]);
        await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }))).resolves.toMatchObject({ content: '내부 답' });
        expect(chat).not.toHaveBeenCalled();
        expect(localChat).toHaveBeenCalledTimes(1);
    });

    it('R11: 판정은 키 주인 범위로만 — 다른 사용자의 작업은 외부 도구 호출을 그대로 한다', async () => {
        observe({ ...scopeFor('u1'), stream: false, choice: 'implicit-auto' }, 'unsupported', Date.now());
        const { state, chat } = externalState([() => ok('B 외부')], { userId: 'u2' });
        await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: 'required', userId: 'u2' }))).resolves.toMatchObject({ content: 'B 외부' });
        expect(chat).toHaveBeenCalledTimes(1);
        expect(state.external).toBe(true);
    });

    it('일반 400(비전 등)은 도구 오류가 아니다 — 전환 0회·기록 0건', async () => {
        const { state, chat } = externalState([() => { throw apiError(400, VISION_400); }]);
        await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }))).rejects.toMatchObject({ status: 400 });
        expect(chat).toHaveBeenCalledTimes(1);
        expect(createClient).not.toHaveBeenCalled();
        expect(toolEvidenceSize()).toBe(0);
    });

    it('R12: 전환 뒤 내부 모델도 실패하면 외부로 되돌아가지 않고 실패한다(재귀 전환 0)', async () => {
        localChat.mockReset().mockRejectedValue(apiError(400, AUTO_400));
        const { state, chat } = externalState([() => { throw apiError(400, AUTO_400); }]);
        await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }))).rejects.toMatchObject({ status: 400 });
        expect(chat).toHaveBeenCalledTimes(1);
        expect(createClient).toHaveBeenCalledTimes(1);
        // 같은 작업의 다음 턴 — 이미 내부라 판정 대상이 아니고 전환도 더 없다
        localChat.mockReset().mockResolvedValue(ok('다음 턴'));
        await chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }));
        expect(createClient).toHaveBeenCalledTimes(1);
        expect(chat).toHaveBeenCalledTimes(1);
    });

    it('전환을 이미 쓴 상태의 필수 거절은 명시적 실패(NOT_SUPPORTED)', async () => {
        const { state } = externalState([() => { throw apiError(400, AUTO_400); }], { fallbackDone: true });
        await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }))).rejects.toMatchObject({ code: 'NOT_SUPPORTED', reason: 'tool_unsupported' });
        expect(createClient).not.toHaveBeenCalled();
    });

    it('인계 턴(도구 없음)·toolRequirement 미지정 도구 턴은 required 로 보지 않는다', async () => {
        const { state, chat } = externalState([() => { throw apiError(400, AUTO_400); }, () => ok('텍스트')]);
        await expect(chatTurnWithRoleFallback(state, params())).resolves.toMatchObject({ content: '텍스트' }); // optional 기본값 → text-only
        expect(chat).toHaveBeenCalledTimes(2);
        expect(createClient).not.toHaveBeenCalled();
    });
});

describe('R9 — 확정된 빈 stop 전환(enforce + EXTERNAL_EMPTY_FALLBACK, 외부 필수 턴만)', () => {
    beforeEach(() => { process.env.EXTERNAL_TOOL_POLICY = 'enforce'; process.env.EXTERNAL_EMPTY_FALLBACK = 'true'; });

    it('외부 필수 턴의 확정된 빈 stop → 내부 전환 1회', async () => {
        const { state, chat } = externalState([() => emptyStop()]);
        await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }))).resolves.toMatchObject({ content: '내부 답' });
        expect(chat).toHaveBeenCalledTimes(1);
        expect(createClient).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['선택적 턴', 'optional', () => emptyStop()],
        ['길이 제한', 'required', () => emptyStop('length')],
        ['종료 사유 미상', 'required', () => ({ role: 'assistant', content: '' })],
        ['추론 전용', 'required', () => ({ ...emptyStop(), thinking: '생각만' })],
    ])('%s 은(는) 전환하지 않고 그대로 돌려준다(기존 빈 응답 유도에 맡김)', async (_l, req, reply) => {
        const { state, chat } = externalState([reply]);
        await chatTurnWithRoleFallback(state, params({ toolRequirement: req }));
        expect(chat).toHaveBeenCalledTimes(1);
        expect(createClient).not.toHaveBeenCalled();
        expect(state.external).toBe(true);
    });

    it('EXTERNAL_EMPTY_FALLBACK 없이 enforce 만이면 빈 stop 은 그대로', async () => {
        delete process.env.EXTERNAL_EMPTY_FALLBACK;
        const { state } = externalState([() => emptyStop()]);
        await chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }));
        expect(createClient).not.toHaveBeenCalled();
    });

    it('정상 도구 호출은 지원으로 관찰하고 전환하지 않는다', async () => {
        const call = { type: 'function', id: 'c1', function: { name: 'read_record', arguments: { id: '7' } } };
        const { state } = externalState([() => ({ role: 'assistant', content: '', tool_calls: [call], metrics: { finish_reason: 'tool_calls' } })]);
        await chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }));
        expect(createClient).not.toHaveBeenCalled();
        expect(toolEvidenceSize()).toBe(1);
    });
});

describe('R7 — 내부 전용 작업', () => {
    it('내부 전용이면 외부 클라이언트를 쓰지 않고, 내부 실패를 외부로 재전송하지 않는다', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        process.env.EXTERNAL_EMPTY_FALLBACK = 'true';
        const extChat = jest.fn();
        resolveRoleClientForUser.mockResolvedValue({ client: { derive: () => ({ chat: extChat }) }, providerId: 'ext-a', modelId: 'big', fullId: 'ext-a:big', toolScope: scopeFor() });
        const state = await initAgentRoleState('t1', 'u1', undefined, { internalOnly: true });
        expect(state).toMatchObject({ external: false, fallbackDone: true, blockedExternal: 'ext-a:big' });
        expect(state.toolScope).toBeUndefined();
        localChat.mockReset().mockRejectedValue(apiError(400, AUTO_400));
        await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: 'required' }))).rejects.toMatchObject({ status: 400 });
        expect(extChat).not.toHaveBeenCalled();
        expect(toolEvidenceSize()).toBe(0);
    });

    it('외부로 해석된 일반 작업은 판정 범위·ID 를 상태에 싣는다(비밀 없음)', async () => {
        resolveRoleClientForUser.mockResolvedValue({ client: {}, providerId: 'ext-a', modelId: 'big', fullId: 'ext-a:big', toolScope: scopeFor() });
        const state = await initAgentRoleState('t1', 'u1');
        expect(state).toMatchObject({ external: true, externalFullId: 'ext-a:big', toolScope: { owner: 'user:u1', via: 'direct' } });
        expect(JSON.stringify(state.toolScope)).not.toContain('key-u1');
    });
});

describe('이력(tool_route) — 전환하지 않은 결과도 남긴다', () => {
    const routes = () => logs.map((l) => { try { return JSON.parse(l) as { stage?: string; taskId?: string; route?: Record<string, unknown> }; } catch { return null; } })
        .filter((r) => r?.stage === 'tool_route').map((r) => ({ taskId: r!.taskId, ...r!.route }) as Record<string, unknown>);

    it('observe 는 observed, 선택적 재시도는 text-only, 이미 전환한 상태의 필수 거절은 blocked', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        await chatTurnWithRoleFallback(externalState([() => { throw apiError(400, AUTO_400); }]).state, params({ toolRequirement: 'required' })).catch(() => undefined);
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        resetToolEvidenceForTest();
        await chatTurnWithRoleFallback(externalState([() => { throw apiError(400, AUTO_400); }, () => ok('t')]).state, params({ toolRequirement: 'optional' }));
        await chatTurnWithRoleFallback(externalState([() => { throw apiError(400, AUTO_400); }], { fallbackDone: true }).state, params({ toolRequirement: 'required' })).catch(() => undefined);
        expect(routes().map((r) => r.outcome)).toEqual(['observed', 'text-only', 'blocked']);
        expect(routes().every((r) => r.taskId === 't1' && r.path === 'agent' && r.requested === 'ext-a:big')).toBe(true);
    });

    it('게이트웨이 경로 전환 기록: via=gateway·근거(basis)가 남고, 키·키 지문·요청 원문은 남지 않는다', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        const { state } = externalState([() => { throw apiError(400, AUTO_400); }]);
        state.toolScope = { ...state.toolScope!, endpoint: 'http://127.0.0.1:4000#ext-a', via: 'gateway' };
        const keyRef = state.toolScope.keyRef;
        await chatTurnWithRoleFallback(state, params({ toolRequirement: 'required', toolRequirementBasis: 'first_action' }));
        const [rec] = routes();
        expect(rec).toMatchObject({ outcome: 'switched', via: 'gateway', requirement: 'required', basis: 'first_action', switches: 1 });
        const raw = JSON.stringify(rec);
        for (const secret of ['key-u1', keyRef, '레코드 7']) expect(raw).not.toContain(secret);
    });
});

describe('첫 행동 턴 사각지대(운영 observe 실측 — 미완 계획 없는 첫 턴의 명시적 도구 요청이 optional 로 처리됨)', () => {
    const firstTurn = agentToolRequirementOf({ finalTurn: false, toolCount: 1, plan: [], toolResults: countToolResults(conversation) });
    const routes = () => logs.map((l) => { try { return JSON.parse(l) as { stage?: string; route?: Record<string, unknown> }; } catch { return null; } })
        .filter((r) => r?.stage === 'tool_route').map((r) => r!.route as Record<string, unknown>);

    it('근거 표: final_turn·no_tools·pending_plan·first_action·tool_history — 요청 문구는 보지 않는다', () => {
        expect(firstTurn).toEqual({ requirement: 'required', basis: 'first_action' });
        expect(agentToolRequirementOf({ finalTurn: true, toolCount: 3, toolResults: 0 })).toEqual({ requirement: 'none', basis: 'final_turn' });
        expect(agentToolRequirementOf({ finalTurn: false, toolCount: 0, toolResults: 0 })).toEqual({ requirement: 'none', basis: 'no_tools' });
        expect(agentToolRequirementOf({ finalTurn: false, toolCount: 1, plan: [{ status: 'not_started' }], toolResults: 4 })).toEqual({ requirement: 'required', basis: 'pending_plan' });
        expect(agentToolRequirementOf({ finalTurn: false, toolCount: 1, plan: [], toolResults: 1 })).toEqual({ requirement: 'optional', basis: 'tool_history' });
        // 도구 결과 수를 모르면 first_action 을 적용하지 않는다(종전 동작)
        expect(agentToolRequirementOf({ finalTurn: false, toolCount: 1 })).toEqual({ requirement: 'optional', basis: 'tool_history' });
        expect(countToolResults([{ role: 'user' }, { role: 'tool' }, { role: 'assistant' }, { role: 'tool' }])).toBe(2);
    });

    it('observe: 첫 행동 턴의 자동 도구 선택 400 은 required·first_action 으로 기록만 — 호출 순서·전환 0회 그대로', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        const { state, chat } = externalState([() => { throw apiError(400, AUTO_400); }]);
        await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: firstTurn.requirement, toolRequirementBasis: firstTurn.basis }))).rejects.toMatchObject({ status: 400 });
        expect(chat).toHaveBeenCalledTimes(1);
        expect(createClient).not.toHaveBeenCalled();
        expect(routes()).toEqual([expect.objectContaining({ outcome: 'observed', requirement: 'required', basis: 'first_action', switches: 0 })]);
    });

    it('enforce: 첫 행동 턴은 도구를 뺀 외부 재질문(허위 완료 위험) 대신 내부 모델로 한 번 전환한다', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        const { state, chat } = externalState([() => { throw apiError(400, AUTO_400); }, () => ok('도구 없이 지어낸 목록')]);
        const out = await chatTurnWithRoleFallback(state, params({ toolRequirement: firstTurn.requirement, toolRequirementBasis: firstTurn.basis }));
        expect(out.content).toBe('내부 답');
        expect(chat).toHaveBeenCalledTimes(1); // 외부 text-only 재질문 없음
        expect((localChat.mock.calls[0][3] as { tools: ToolDefinition[] }).tools).toEqual([tool]);
        expect(routes()).toEqual([expect.objectContaining({ outcome: 'switched', basis: 'first_action', switches: 1 })]);
    });

    it('enforce: 도구 결과가 생긴 뒤의 미완 단계 없는 턴은 optional — 같은 외부 모델로 도구 없이 다시(강제 전환 아님)', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        const later = agentToolRequirementOf({ finalTurn: false, toolCount: 1, plan: [], toolResults: 1 });
        const { state, chat } = externalState([() => { throw apiError(400, AUTO_400); }, () => ok('외부 마무리')]);
        const out = await chatTurnWithRoleFallback(state, params({ toolRequirement: later.requirement, toolRequirementBasis: later.basis }));
        expect(out.content).toBe('외부 마무리');
        expect(chat).toHaveBeenCalledTimes(2);
        expect(createClient).not.toHaveBeenCalled();
        expect(routes()).toEqual([expect.objectContaining({ outcome: 'text-only', requirement: 'optional', basis: 'tool_history' })]);
    });
});

describe('observe — 외부 필수 턴의 확정된 빈 stop 도 enforce 였다면의 전환으로 기록만(반환·호출·상태 그대로)', () => {
    const routes = () => logs.map((l) => { try { return JSON.parse(l) as { stage?: string; taskId?: string; route?: Record<string, unknown> }; } catch { return null; } })
        .filter((r) => r?.stage === 'tool_route').map((r) => ({ taskId: r!.taskId, ...r!.route }) as Record<string, unknown>);
    const observeLines = () => logs.filter((l) => l.startsWith('[ToolRoute]') && l.includes('관찰(observe)'));
    const FIRST = agentToolRequirementOf({ finalTurn: false, toolCount: 1, plan: [], toolResults: 0 });
    const PENDING_PLAN = agentToolRequirementOf({ finalTurn: false, toolCount: 1, plan: [{ status: 'in_progress' }], toolResults: 3 });
    const LATER = agentToolRequirementOf({ finalTurn: false, toolCount: 1, plan: [], toolResults: 1 });
    type Req = ReturnType<typeof agentToolRequirementOf>;

    /** 같은 입력을 정책 하나로 한 턴 — 반환·호출·상태·기록을 모은다 */
    async function turn(mode: 'off' | 'observe' | 'enforce', flag: 'true' | 'false', reply: () => unknown, req: Req) {
        if (mode === 'off') delete process.env.EXTERNAL_TOOL_POLICY; else process.env.EXTERNAL_TOOL_POLICY = mode;
        process.env.EXTERNAL_EMPTY_FALLBACK = flag;
        jest.clearAllMocks();
        logs.length = 0;
        resetToolEvidenceForTest();
        localChat.mockReset().mockResolvedValue(ok('내부 답'));
        const { state, chat } = externalState([reply]);
        const out = await chatTurnWithRoleFallback(state, params({ toolRequirement: req.requirement, toolRequirementBasis: req.basis }));
        return {
            out,
            sent: chat.mock.calls.map((_c, i) => sentTools(chat, i).tools),
            internalCalls: createClient.mock.calls.length,
            state: { external: state.external, fallbackDone: state.fallbackDone, requireExecutionProof: state.requireExecutionProof },
            routes: routes(),
            lines: observeLines(),
        };
    }

    /** [이름, 응답, 근거, enforce 기록(EXTERNAL_EMPTY_FALLBACK=false), enforce 기록(=true)] — enforce 는 종전 그대로의 기대값 */
    const CASES: Array<[string, () => unknown, Req, string[][], string[][]]> = [
        ['첫 행동 턴(required/first_action)의 확정된 빈 stop', () => emptyStop(), FIRST, [], [['empty_tool_turn', 'switched']]],
        ['미완 계획 턴(required/pending_plan)의 확정된 빈 stop', () => emptyStop(), PENDING_PLAN, [], [['empty_tool_turn', 'switched']]],
        ['선택 턴(optional/tool_history)의 빈 stop', () => emptyStop(), LATER, [], []],
        ['필수 턴의 길이 제한', () => emptyStop('length'), FIRST, [], []],
        ['필수 턴의 종료 사유 미상', () => ({ role: 'assistant', content: '' }), FIRST, [], []],
        ['필수 턴의 추론 전용', () => ({ ...emptyStop(), thinking: '생각만' }), FIRST, [], []],
    ];

    describe.each(['false', 'true'] as const)('EXTERNAL_EMPTY_FALLBACK=%s', (flag) => {
        it.each(CASES)('%s', async (_label, reply, req, enforceFalse, enforceTrue) => {
            const off = await turn('off', flag, reply, req);
            const observed = await turn('observe', flag, reply, req);
            const enforced = await turn('enforce', flag, reply, req);
            // 동작 무변화: 반환·외부 호출(보낸 도구)·내부 전환 0·상태(실행 근거 요구 포함)가 off 와 같다
            expect(observed.out).toEqual(off.out);
            expect(observed.sent).toEqual(off.sent);
            expect(observed.internalCalls).toBe(0);
            expect(off.internalCalls).toBe(0);
            expect(observed.state).toEqual(off.state);
            expect(off.routes).toEqual([]);
            expect(off.lines).toEqual([]);
            // enforce 는 종전 그대로, observe 는 같은 사유로 observed — 최대 1건, 로그도 1줄
            const expected = flag === 'true' ? enforceTrue : enforceFalse;
            expect(enforced.routes.map((r) => [r.reason, r.outcome])).toEqual(expected);
            expect(observed.routes.map((r) => [r.reason, r.outcome, r.decision])).toEqual(expected.map(([reason]) => [reason, 'observed', 'local']));
            expect(observed.lines).toHaveLength(expected.length);
        });
    });

    it.each([
        ['선택 턴(tool_history)', LATER, false, 'text-only', 'text-only'],
        ['첫 행동 턴(first_action)', FIRST, false, 'local', 'switched'],
        ['이미 전환을 쓴 상태의 필수 턴', FIRST, true, 'blocked', 'blocked'],
    ] as const)('자동 도구 선택 400 의 observed decision — %s: %s (enforce 는 %s)', async (_label, req, fallbackDone, decision, enforceOutcome) => {
        const once = async (mode: 'observe' | 'enforce') => {
            process.env.EXTERNAL_TOOL_POLICY = mode;
            logs.length = 0;
            resetToolEvidenceForTest();
            const { state } = externalState([() => { throw apiError(400, AUTO_400); }, () => ok('도구 없이 다시')], { fallbackDone });
            await chatTurnWithRoleFallback(state, params({ toolRequirement: req.requirement, toolRequirementBasis: req.basis })).catch(() => undefined);
            return routes().map((r) => [r.reason, r.outcome, r.decision]);
        };
        expect(await once('observe')).toEqual([['tool_unsupported', 'observed', decision]]);
        expect(await once('enforce')).toEqual([['tool_unsupported', enforceOutcome, undefined]]); // enforce 기록은 outcome 이 결과 — decision 없음
    });

    it('기록 모양: 근거(basis)·via·모델 ID·switches 0 — 요청 원문·키는 없다', async () => {
        const observed = await turn('observe', 'true', () => emptyStop(), FIRST);
        expect(observed.routes).toEqual([{
            taskId: 't1', path: 'agent', via: 'direct', requested: 'ext-a:big', reason: 'empty_tool_turn', requirement: 'required', basis: 'first_action',
            decision: 'local', switches: 0, outcome: 'observed', latencyMs: expect.any(Number),
        }]);
        expect(observed.lines).toEqual([expect.stringContaining('t1 ext-a:big 필수 턴(first_action)의 확정된 빈 stop — enforce 였다면 내부 전환 관찰(observe)')]);
        const raw = JSON.stringify(observed.routes) + observed.lines.join('\n');
        for (const secret of ['key-u1', '레코드 7']) expect(raw).not.toContain(secret);
    });

    it('같은 실행의 다음 필수 턴이 또 빈 stop 이어도 기록은 1건 — enforce 는 첫 턴에서 내부로 바꿔 그 뒤 외부 판정이 없다', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'observe';
        process.env.EXTERNAL_EMPTY_FALLBACK = 'true';
        const { state, chat } = externalState([() => emptyStop()]);
        for (let i = 0; i < 2; i++) {
            await expect(chatTurnWithRoleFallback(state, params({ toolRequirement: FIRST.requirement, toolRequirementBasis: FIRST.basis }))).resolves.toMatchObject({ content: '' });
        }
        expect(chat).toHaveBeenCalledTimes(2);
        expect(createClient).not.toHaveBeenCalled();
        expect(state).toMatchObject({ external: true, fallbackDone: false, observedSwitch: true });
        expect(routes().map((r) => [r.reason, r.outcome])).toEqual([['empty_tool_turn', 'observed']]);
        expect(observeLines()).toHaveLength(1);

        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        logs.length = 0;
        const e = externalState([() => emptyStop()]);
        for (let i = 0; i < 2; i++) await chatTurnWithRoleFallback(e.state, params({ toolRequirement: FIRST.requirement, toolRequirementBasis: FIRST.basis }));
        expect(e.chat).toHaveBeenCalledTimes(1); // 둘째 턴은 내부 모델
        expect(routes().map((r) => [r.reason, r.outcome])).toEqual([['empty_tool_turn', 'switched']]);
    });
});

it('역할 게이트웨이 인증 실패는 사용자 키 오류나 내부 모델 전환으로 숨기지 않는다', async () => {
    const { state, chat } = externalState([() => { throw apiError(401, { error: { code: 'gateway_auth_failed' } }); }]);
    state.toolScope = { ...scopeFor(), via: 'gateway' };
    await expect(chatTurnWithRoleFallback(state, params())).rejects.toMatchObject({ status: 401 });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(createClient).not.toHaveBeenCalled();
});
