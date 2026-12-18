/**
 * 역할 모델 전환 결정 — 턴 호출 밖(role-model-switch 2단계): 방식 정하기 · 묻기 · 네 가지 답 · 거절·만료·취소 · 주차 · 재개.
 */
const mockRequest = jest.fn();
const mockIsUnattended = jest.fn(() => false);
jest.mock('../../task-sandbox/approval-gate', () => ({ getApprovalRegistry: () => ({ request: mockRequest, isUnattended: mockIsUnattended }) }));
const mockCount = jest.fn();
const mockTakeoverLatest = jest.fn();
jest.mock('../../../data/repositories/agent-task-approval-repository', () => ({
    AgentTaskApprovalRepository: jest.fn().mockImplementation(() => ({ countConcludedForTaskTool: mockCount, takeoverLatestDecisionForTool: mockTakeoverLatest })),
}));
const mockMarkParked = jest.fn();
jest.mock('../../../data/repositories/agent-task-repository', () => ({
    AgentTaskRepository: jest.fn().mockImplementation(() => ({ markParked: mockMarkParked })),
}));
const mockGetPreferences = jest.fn();
jest.mock('../../../data/repositories/user-repository', () => ({
    UserRepository: jest.fn().mockImplementation(() => ({ getPreferences: mockGetPreferences })),
}));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
const mockConfig = { roleModelFallbackDefault: 'ask' };
jest.mock('../../../config/env', () => ({ getConfig: () => mockConfig }));
const mockPolicy = jest.fn();
jest.mock('../../org/effective-policy', () => ({ resolveEffectivePolicy: (...a: unknown[]) => mockPolicy(...a) }));
const mockPutAssignment = jest.fn();
jest.mock('../../model-assignments-service', () => ({ putAssignment: (...a: unknown[]) => mockPutAssignment(...a) }));
const mockLogAudit = jest.fn();
jest.mock('../../AuditService', () => ({ getAuditService: () => ({ logAudit: mockLogAudit }) }));
const mockWriteCheckpoint = jest.fn();
jest.mock('../turn-reentry', () => ({ writeTurnCheckpoint: (...a: unknown[]) => mockWriteCheckpoint(...a) }));
jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return { ...actual, AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, MODEL_SWITCH_ASK_MAX: 3 } };
});
jest.mock('../../../llm', () => ({ createClient: jest.fn(() => ({ model: 'local-agent-model', derive: jest.fn() })) }));
jest.mock('../../model-role-resolver', () => ({ resolveRoleClientForUser: jest.fn() }));
jest.mock('../../../config/model-roles', () => ({ getModelForRole: (role: string) => `local-${role}-model` }));
jest.mock('../../../utils/logger', () => ({ createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }) }));

import {
    applyCarriedModelSwitch, buildModelSwitchArgs, callTurnWithModelSwitch, describeRoleModelFallback, parkForModelSwitch, prepareModelSwitch, startModelSwitch,
    type ModelSwitchContext,
} from '../model-switch';
import { ModelSwitchRequired, type AgentRoleState } from '../role-client';
import { AgentTaskAbort, AgentTaskParked } from '../types';
import type { LLMClient } from '../../../llm';

const extState = (over: Partial<AgentRoleState> = {}): AgentRoleState => ({
    client: { model: 'ext-model' } as unknown as LLMClient, external: true, fallbackDone: false, externalFullId: 'ext:model', switchMode: 'ask', ...over,
});
const required = (mode: 'ask' | 'never' = 'ask', reason: ModelSwitchRequired['info']['reason'] = 'INSUFFICIENT_CREDIT') =>
    new ModelSwitchRequired({ reason, status: 402, fromModel: 'ext:model', mode });

function ctx(state: AgentRoleState, over: Partial<ModelSwitchContext> = {}) {
    const notes: Array<[string, string]> = [];
    const c: ModelSwitchContext = {
        state, taskId: 't1', userId: 'u1', signal: new AbortController().signal, approvalTimeoutMs: 1_000,
        onNote: (type, note) => { notes.push([type, note]); },
        onApprovalPending: jest.fn(), onApprovalDecided: jest.fn(), onWaited: jest.fn(),
        park: jest.fn(async () => { throw new AgentTaskParked(); }),
        ...over,
    };
    return { c, notes };
}

/** 첫 호출은 전환 결정을 던지고, 그다음부터는 성공하는 턴 호출. */
function failingOnce(err: Error = required()) {
    let n = 0;
    return jest.fn(async () => { if (n++ === 0) throw err; return 'turn ok'; });
}

const answered = (text?: string) => ({ decision: 'approved', waitedMs: 250, ...(text !== undefined ? { text } : {}) });

beforeEach(() => {
    jest.clearAllMocks();
    mockCount.mockResolvedValue(0);
    mockConfig.roleModelFallbackDefault = 'ask';
    mockPolicy.mockResolvedValue({});
    mockGetPreferences.mockResolvedValue({});
});

describe('prepareModelSwitch — 작업 시작 때 방식', () => {
    it('사용자 설정 → 관리자 기본값 순, 조직 하한이 더 엄격하면 하한', async () => {
        const s1 = extState({ switchMode: undefined });
        mockGetPreferences.mockResolvedValueOnce({ roleModelFallback: 'auto' });
        await prepareModelSwitch(s1, { taskId: 't1', userId: 'u1' });
        expect(s1.switchMode).toBe('auto');

        const s2 = extState({ switchMode: undefined });
        mockConfig.roleModelFallbackDefault = 'auto';
        mockPolicy.mockResolvedValueOnce({ roleModelFallbackMin: 'never' });
        await prepareModelSwitch(s2, { taskId: 't1', userId: 'u1' });
        expect(s2.switchMode).toBe('never');
    });

    it.each(['schedule', 'trigger'] as const)('%s(무인)는 설정을 읽지 않고 auto, 단계 기록용 표시를 단다', async (origin) => {
        const s = extState({ switchMode: undefined });
        mockGetPreferences.mockResolvedValue({ roleModelFallback: 'never' });
        await prepareModelSwitch(s, { taskId: 't1', userId: 'u1', unattendedOrigin: origin });
        expect(s).toMatchObject({ switchMode: 'auto', switchUnattended: true });
        expect(mockGetPreferences).not.toHaveBeenCalled();
    });

    it('승인 레지스트리의 무인 표시(예약 실행기)도 무인으로 본다', async () => {
        mockIsUnattended.mockReturnValueOnce(true);
        const s = extState({ switchMode: undefined });
        await prepareModelSwitch(s, { taskId: 't1', userId: 'u1' });
        expect(s.switchMode).toBe('auto');
        expect(mockIsUnattended).toHaveBeenCalledWith('t1');
    });

    it('사용자 설정을 읽지 못하면 관리자 기본값(fail-open)', async () => {
        const s = extState({ switchMode: undefined });
        mockGetPreferences.mockRejectedValueOnce(new Error('db down'));
        mockConfig.roleModelFallbackDefault = 'never';
        await prepareModelSwitch(s, { taskId: 't1', userId: 'u1' });
        expect(s.switchMode).toBe('never');
    });

    it('내부 모델로 시작한 작업은 아무것도 읽지 않는다(내부 전용·내부 모델 동작 불변)', async () => {
        const s: AgentRoleState = { client: {} as LLMClient, external: false, fallbackDone: false };
        await prepareModelSwitch(s, { taskId: 't1', userId: 'u1' });
        expect(s.switchMode).toBeUndefined();
        expect(mockGetPreferences).not.toHaveBeenCalled();
        expect(mockIsUnattended).not.toHaveBeenCalled();
    });

    it('설정 화면용 — 고르지 않았을 때 쓰일 방식과 조직 하한', async () => {
        mockConfig.roleModelFallbackDefault = 'auto';
        mockPolicy.mockResolvedValueOnce({ roleModelFallbackMin: 'ask' });
        expect(await describeRoleModelFallback('u1')).toEqual({ default: 'ask', orgMin: 'ask' });
        mockPolicy.mockResolvedValueOnce({});
        expect(await describeRoleModelFallback('u1')).toEqual({ default: 'auto', orgMin: null });
    });
});

describe('callTurnWithModelSwitch — 묻고 답 적용', () => {
    it('전환 결정이 없으면 그대로 돌려준다(묻지 않는다)', async () => {
        const { c } = ctx(extState());
        expect(await callTurnWithModelSwitch(async () => 'plain', c, 4)).toBe('plain');
        expect(mockRequest).not.toHaveBeenCalled();
    });

    it('never — 묻지 않고 사유를 단계 기록에 남긴 뒤 role_model_switch_refused 로 실패', async () => {
        const { c, notes } = ctx(extState({ switchMode: 'never' }));
        await expect(callTurnWithModelSwitch(failingOnce(required('never')), c, 4)).rejects.toThrow('role_model_switch_refused');
        expect(mockRequest).not.toHaveBeenCalled();
        expect(notes).toEqual([['model_switch', expect.stringContaining('INSUFFICIENT_CREDIT')]]);
    });

    it('ask — 질문형 승인 model_switch(역할·현재 모델·사유·대상 모델·네 선택지)를 작업 신호로 낸다', async () => {
        mockRequest.mockResolvedValueOnce(answered('local_once'));
        const { c } = ctx(extState());
        await callTurnWithModelSwitch(failingOnce(), c, 4);
        const [input, opts] = mockRequest.mock.calls[0];
        expect(input).toMatchObject({ taskId: 't1', userId: 'u1', toolName: 'model_switch' });
        expect(input.args).toMatchObject({
            role: 'agent', fromModel: 'ext:model', toModel: 'local-llm:local-agent-model', reason: 'INSUFFICIENT_CREDIT', status: 402,
            answerChoices: ['local_once', 'local_always', 'retry', 'abort'],
        });
        expect(input.args.question).toEqual(expect.stringContaining('4) 작업 중단'));
        expect(opts).toMatchObject({ timeoutMs: 1_000, signal: c.signal, parkable: true });
        opts.onPending();
        expect(c.onApprovalPending).toHaveBeenCalledWith('model_switch');
    });

    it('local_once — 이 작업만 전환하고 같은 턴을 다시 부른다. 대기 시간은 예산에서 뺀다', async () => {
        mockRequest.mockResolvedValueOnce(answered('local_once'));
        const state = extState();
        const { c, notes } = ctx(state);
        const call = failingOnce();
        expect(await callTurnWithModelSwitch(call, c, 4)).toBe('turn ok');
        expect(call).toHaveBeenCalledTimes(2);
        expect(state).toMatchObject({ external: false, fallbackDone: true });
        expect(c.onWaited).toHaveBeenCalledWith(250);
        expect(c.onApprovalDecided).toHaveBeenCalled();
        expect(mockPutAssignment).not.toHaveBeenCalled();
        expect(notes.map(([t]) => t)).toEqual(['model_switch', 'model_fallback']);
    });

    it('local_always — 전환하고 그 사용자의 agent 슬롯 배정을 로컬 기본 모델로 저장한다(감사 포함)', async () => {
        mockRequest.mockResolvedValueOnce(answered('2'));
        mockPutAssignment.mockResolvedValueOnce({ assignment: {}, previous: 'ext:model' });
        const state = extState();
        const { c, notes } = ctx(state);
        await callTurnWithModelSwitch(failingOnce(), c, 4);
        expect(mockPutAssignment).toHaveBeenCalledWith({ scope: 'u1', slotId: 'agent', admin: false, model: 'local-llm:local-agent-model' });
        expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'user_model_assignment_set', userId: 'u1', resourceType: 'model_assignment' }));
        expect(state.fallbackDone).toBe(true);
        expect(notes[1][1]).toContain('배정도 로컬 모델로 저장');
    });

    it('local_always 저장이 실패해도 이번 작업은 전환한다(실패를 단계 기록에 남긴다)', async () => {
        mockRequest.mockResolvedValueOnce(answered('local_always'));
        mockPutAssignment.mockRejectedValueOnce(new Error('slot locked'));
        const state = extState();
        const { c, notes } = ctx(state);
        expect(await callTurnWithModelSwitch(failingOnce(), c, 4)).toBe('turn ok');
        expect(state.fallbackDone).toBe(true);
        expect(notes[1][1]).toContain('저장은 실패');
    });

    it('retry — 전환하지 않고 같은 외부 모델로 다시 부른다. 또 실패하면 다시 묻는다', async () => {
        mockRequest.mockResolvedValueOnce(answered('retry')).mockResolvedValueOnce(answered('local_once'));
        mockCount.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
        const state = extState();
        const { c } = ctx(state);
        let n = 0;
        const call = jest.fn(async () => {
            n++;
            if (n === 1) throw required();
            if (n === 2) { expect(state.external).toBe(true); throw required('ask', 'NO_RESPONSE'); }
            return 'turn ok';
        });
        expect(await callTurnWithModelSwitch(call, c, 4)).toBe('turn ok');
        expect(call).toHaveBeenCalledTimes(3);
        expect(mockRequest).toHaveBeenCalledTimes(2);
        expect(mockRequest.mock.calls[1][0].args.reason).toBe('NO_RESPONSE');
        expect(state.fallbackDone).toBe(true);
    });

    it('질문 상한에 닿은 마지막 질문에는 다시 시도가 없다', async () => {
        mockCount.mockResolvedValueOnce(2); // 이미 두 번 물어 끝났다(상한 3)
        mockRequest.mockResolvedValueOnce(answered('local_once'));
        const { c } = ctx(extState());
        await callTurnWithModelSwitch(failingOnce(), c, 4);
        expect(mockRequest.mock.calls[0][0].args.answerChoices).toEqual(['local_once', 'local_always', 'abort']);
    });

    it.each([
        ['작업 중단 답', answered('abort'), '작업 중단'],
        ['거절', { decision: 'rejected', reason: 'user', waitedMs: 5 }, '거절'],
        ['응답 없음(만료)', { decision: 'rejected', reason: 'timeout', waitedMs: 1_000 }, '답이 없어'],
    ])('%s — 전환하지 않고 role_model_switch_stopped 로 실패한다', async (_label, decision, noteText) => {
        mockRequest.mockResolvedValueOnce(decision);
        const state = extState();
        const { c, notes } = ctx(state);
        const call = failingOnce();
        await expect(callTurnWithModelSwitch(call, c, 4)).rejects.toThrow('role_model_switch_stopped');
        expect(call).toHaveBeenCalledTimes(1);
        expect(state).toMatchObject({ external: true, fallbackDone: false });
        expect(notes[notes.length - 1][1]).toContain(noteText);
    });

    it('글 없이 승인(구조를 모르는 클라이언트의 승인 버튼)은 "예" — 이번만 로컬로', async () => {
        mockRequest.mockResolvedValueOnce(answered());
        const state = extState();
        await callTurnWithModelSwitch(failingOnce(), ctx(state).c, 4);
        expect(state.fallbackDone).toBe(true);
        expect(mockPutAssignment).not.toHaveBeenCalled();
    });

    it('작업 취소로 끝난 대기는 AgentTaskAbort', async () => {
        mockRequest.mockResolvedValueOnce({ decision: 'rejected', reason: 'abort', waitedMs: 3 });
        await expect(callTurnWithModelSwitch(failingOnce(), ctx(extState()).c, 4)).rejects.toBeInstanceOf(AgentTaskAbort);
    });

    it('주차로 넘어가면 park 를 부른다(대기 시간은 그래도 뺀다)', async () => {
        mockRequest.mockResolvedValueOnce({ decision: 'rejected', reason: 'parked', waitedMs: 60_000 });
        const { c } = ctx(extState());
        await expect(callTurnWithModelSwitch(failingOnce(), c, 4)).rejects.toBeInstanceOf(AgentTaskParked);
        expect(c.park).toHaveBeenCalledWith(4);
        expect(c.onWaited).toHaveBeenCalledWith(60_000);
    });
});

describe('parkForModelSwitch', () => {
    it('이 턴 앞(턴-1)을 체크포인트로 남기고 paused·주차 표식 뒤 AgentTaskParked', async () => {
        const update = jest.fn(async () => undefined);
        const conversation = [{ role: 'user' as const, content: 'goal' }];
        const proof = extState();
        await expect(parkForModelSwitch({ taskId: 't1', conversation, completedTurn: 4, taskRuntime: null, proof, update })).rejects.toBeInstanceOf(AgentTaskParked);
        expect(mockWriteCheckpoint).toHaveBeenCalledWith('t1', conversation, 4, null, proof);
        expect(update).toHaveBeenCalledWith({ status: 'paused' });
        expect(mockMarkParked).toHaveBeenCalledWith('t1');
    });
});

describe('applyCarriedModelSwitch — 재개', () => {
    const row = (status: 'approved' | 'rejected', answer: string | null, fresh: boolean) => ({
        status, answer_text: answer, fresh,
        args: buildModelSwitchArgs({ fromModel: 'ext:model', toModel: 'local-llm:local-agent-model', reason: 'NO_RESPONSE', choices: ['local_once', 'local_always', 'retry', 'abort'] }),
    });
    const p = (notes: Array<[string, string]>) => ({ taskId: 't1', userId: 'u1', onNote: (t: string, n: string) => { notes.push([t, n]); } });

    it('주차 중 받은 local_once 를 모델을 부르기 전에 적용한다', async () => {
        mockTakeoverLatest.mockResolvedValueOnce(row('approved', 'local_once', true));
        const state = extState();
        const notes: Array<[string, string]> = [];
        await applyCarriedModelSwitch(state, p(notes));
        expect(state.fallbackDone).toBe(true);
        expect(notes[0]).toEqual(['model_fallback', expect.stringContaining('NO_RESPONSE')]);
    });

    it('주차 중 받은 local_always 는 배정 저장까지', async () => {
        mockTakeoverLatest.mockResolvedValueOnce(row('approved', 'local_always', true));
        mockPutAssignment.mockResolvedValueOnce({ assignment: {}, previous: null });
        await applyCarriedModelSwitch(extState(), p([]));
        expect(mockPutAssignment).toHaveBeenCalled();
    });

    it.each([
        ['거절', row('rejected', null, true)],
        ['작업 중단', row('approved', 'abort', true)],
    ])('주차 중 받은 %s 는 role_model_switch_stopped', async (_l, r) => {
        mockTakeoverLatest.mockResolvedValueOnce(r);
        await expect(applyCarriedModelSwitch(extState(), p([]))).rejects.toThrow('role_model_switch_stopped');
    });

    it('주차 중 받은 retry 는 전환하지 않는다(같은 외부 모델로 다시 부른다)', async () => {
        mockTakeoverLatest.mockResolvedValueOnce(row('approved', 'retry', true));
        const state = extState();
        await applyCarriedModelSwitch(state, p([]));
        expect(state.external).toBe(true);
    });

    it('앞서 쓴 로컬 답은 다른 질문으로 주차했다 재개해도 되살린다 — 다시 묻지 않는다', async () => {
        mockTakeoverLatest.mockResolvedValueOnce(row('approved', 'local_once', false));
        const state = extState();
        const notes: Array<[string, string]> = [];
        await applyCarriedModelSwitch(state, p(notes));
        expect(state.fallbackDone).toBe(true);
        expect(notes[0][1]).toContain('앞서 고른 답');
        expect(mockPutAssignment).not.toHaveBeenCalled();
    });

    it('앞서 쓴 다시 시도·거절은 되살릴 전환이 없다', async () => {
        mockTakeoverLatest.mockResolvedValueOnce(row('approved', 'retry', false));
        const s1 = extState();
        await applyCarriedModelSwitch(s1, p([]));
        expect(s1.external).toBe(true);
        mockTakeoverLatest.mockResolvedValueOnce(row('rejected', null, false));
        await expect(applyCarriedModelSwitch(extState(), p([]))).resolves.toBeUndefined();
    });

    it('답이 없거나 내부 모델이면 아무것도 하지 않는다', async () => {
        mockTakeoverLatest.mockResolvedValueOnce(undefined);
        const s = extState();
        await applyCarriedModelSwitch(s, p([]));
        expect(s.external).toBe(true);
        await applyCarriedModelSwitch({ client: {} as LLMClient, external: false, fallbackDone: false }, p([]));
        expect(mockTakeoverLatest).toHaveBeenCalledTimes(1);
    });
});

describe('startModelSwitch — 실행 시작', () => {
    it('방식을 정한 뒤 재개면 주차 중 받은 답을 적용하고, 턴 호출 맥락(시작 전용 값 제외)을 돌려준다', async () => {
        mockGetPreferences.mockResolvedValueOnce({ roleModelFallback: 'never' });
        mockTakeoverLatest.mockResolvedValueOnce({ status: 'approved', answer_text: 'local_once', fresh: true,
            args: buildModelSwitchArgs({ fromModel: 'ext:model', toModel: 'local-llm:local-agent-model', reason: 'NO_RESPONSE', choices: ['local_once', 'abort'] }) });
        const state = extState({ switchMode: undefined });
        const { c } = ctx(state);
        const out = await startModelSwitch({ ...c, resume: true });
        expect(state).toMatchObject({ switchMode: 'never', fallbackDone: true });
        expect(out).toEqual(c);
        expect(out).not.toHaveProperty('resume');
    });

    it('새 실행은 주차 답을 찾지 않는다, 예약이면 auto', async () => {
        const state = extState({ switchMode: undefined });
        await startModelSwitch({ ...ctx(state).c, resume: false, unattendedOrigin: 'schedule' });
        expect(state.switchMode).toBe('auto');
        expect(mockTakeoverLatest).not.toHaveBeenCalled();
    });

    it('실행 입력에 출처가 없으면 작업 행의 무인 출처(233)를 쓴다 — 주차·부팅 복구 재개도 auto', async () => {
        mockGetPreferences.mockResolvedValue({ roleModelFallback: 'never' });
        const resumed = extState({ switchMode: undefined });
        const out = await startModelSwitch({ ...ctx(resumed).c, resume: true, storedOrigin: 'trigger' });
        expect(resumed.switchMode).toBe('auto');
        expect(out).not.toHaveProperty('storedOrigin');
        // NULL(사람이 만든 작업·233 이전 행)·알 수 없는 값은 사용자 설정을 따른다
        for (const storedOrigin of [null, undefined, 'cron']) {
            const s = extState({ switchMode: undefined });
            await startModelSwitch({ ...ctx(s).c, resume: true, storedOrigin });
            expect(s.switchMode).toBe('never');
        }
    });
});
