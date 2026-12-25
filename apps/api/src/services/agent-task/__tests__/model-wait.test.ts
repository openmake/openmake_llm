/**
 * 모델 대기 주차 — 모델 서버가 한동안 응답하지 못하면(재시도·대기를 다 쓴 일시적 오류) 작업을 실패시키지 않고 멈춰 둔다.
 */
const markParked = jest.fn(async (..._a: unknown[]) => undefined);
const updateAgentTask = jest.fn(async (..._a: unknown[]) => undefined);
const getAgentTask = jest.fn(async (_id: string): Promise<Record<string, unknown> | undefined> => undefined);
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}), getUnifiedDatabase: () => ({ updateAgentTask: (...a: unknown[]) => updateAgentTask(...a), getAgentTask: (id: string) => getAgentTask(id) }) }));
const listParkedTasks = jest.fn();
const failParkedTask = jest.fn(async (..._a: unknown[]) => true);
jest.mock('../../../data/repositories/agent-task-repository', () => ({ AgentTaskRepository: jest.fn().mockImplementation(() => ({
    markParked: (...a: unknown[]) => markParked(...a),
    listParkedTasks: (...a: unknown[]) => listParkedTasks(...a),
    failParkedTask: (...a: unknown[]) => failParkedTask(...a),
})) }));
// 작업 모델 해석(A4) — 기본은 내부 모델. 시험마다 사용자별 모델을 바꾼다.
const resolveRole = jest.fn();
jest.mock('../../model-role-resolver', () => ({ resolveRoleClientForUser: (...a: unknown[]) => resolveRole(...a) }));
const vision = jest.fn((_p: string, _m: string): boolean | undefined => undefined);
jest.mock('../../chat-service/model-capabilities', () => ({ knownExternalVision: (p: string, m: string) => vision(p, m) }));
const resumeParkedTask = jest.fn(async (_id: string) => true);
jest.mock('../hitl-park', () => ({ resumeParkedTask: (id: string) => resumeParkedTask(id) }));
const unattended = new Set<string>();
jest.mock('../../task-sandbox/approval-gate', () => ({ getApprovalRegistry: () => ({ isUnattended: (id: string) => unattended.has(id) }) }));
const loop = { MODEL_WAIT_ENABLED: true, MODEL_WAIT_MAX_MS: 60_000, MODEL_WAIT_PROBE_TIMEOUT_MS: 1000 };
jest.mock('../../../config/agent-task-turn-loop', () => ({ AGENT_TASK_TURN_LOOP: loop }));
let beside = false;
jest.mock('../../../config/beside-server', () => ({ isBesideServer: () => beside }));
const chat = jest.fn();
jest.mock('../../../llm', () => ({ createClient: () => ({ derive: () => ({ chat: (...a: unknown[]) => chat(...a) }) }) }));
jest.mock('../../../config/model-roles', () => ({ getModelForRole: () => 'agent-model' }));
// 실행 밖 종료 공용 지점 — 쓰기를 그대로 돌리고 어느 작업에 불렸는지만 본다(후처리는 out-of-run-terminal.test)
const endTaskOutOfRun = jest.fn(async (_id: string, write: () => Promise<boolean>) => write());
jest.mock('../out-of-run-terminal', () => ({ endTaskOutOfRun: (id: string, w: () => Promise<boolean>) => endTaskOutOfRun(id, w) }));

import { parkForModelOutage, modelWaitAction, probeAgentModel, sweepModelWaitTasks, AGENT_TASK_MODEL_WAIT_EXPIRED_ERROR } from '../model-wait';
import { AgentTaskParked, AgentTaskAbort } from '../types';
import { AgentTaskTurnTimeout } from '../turn-call';
import { AGENT_TASK_MODEL_OUTAGE_ERROR, classifyAgentTaskFailure } from '../../../config/agent-task-failure-class';

const outage = Object.assign(new Error('503 Service Unavailable'), { status: 503 });
const ctx = () => ({ taskId: 't1', signal: new AbortController().signal, update: jest.fn(async () => undefined) });

beforeEach(() => {
    jest.clearAllMocks(); unattended.clear(); loop.MODEL_WAIT_ENABLED = true; resumeParkedTask.mockResolvedValue(true);
    failParkedTask.mockResolvedValue(true);
    resolveRole.mockImplementation(async () => ({ providerId: 'local-llm', modelId: 'agent-model', fullId: 'local-llm:agent-model', client: { derive: () => ({ chat: (...a: unknown[]) => chat(...a) }) } }));
});

describe('서버 옆에서 도는 평가', () => {
    afterEach(() => { beside = false; });
    it.each([true, false])('모델 장애면 멈춰 두지 않고 정한 코드로 끝낸다 — 대기 기능이 켜져 있든(%s) 아니든', async (enabled) => {
        beside = true;
        loop.MODEL_WAIT_ENABLED = enabled;
        const c = ctx();
        await expect(parkForModelOutage(outage, c)).rejects.toThrow(AGENT_TASK_MODEL_OUTAGE_ERROR);
        const other = new Error('도구 오류');
        await expect(parkForModelOutage(other, c)).rejects.toBe(other);
        expect(c.update).not.toHaveBeenCalled();
        expect(markParked).not.toHaveBeenCalled();
        expect(classifyAgentTaskFailure(AGENT_TASK_MODEL_OUTAGE_ERROR)).toBe('llm_error');
    });
});

describe('parkForModelOutage', () => {
    it('재시도를 다 쓴 일시적 모델 오류면 작업을 멈춰 두고(paused + model_wait) 주차로 끝낸다', async () => {
        const c = ctx();
        const err = await parkForModelOutage(outage, c).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(AgentTaskParked);
        expect((err as Error).message).toBe('model_wait');
        expect(c.update).toHaveBeenCalledWith({ status: 'paused' });
        expect(markParked).toHaveBeenCalledWith('t1', 'model_wait');
    });

    it('연결 오류(status 없음)도 같다', async () => {
        await expect(parkForModelOutage(new Error('Connection error.'), ctx())).rejects.toBeInstanceOf(AgentTaskParked);
    });

    it.each([
        ['모델 탓이 아닌 오류(400)', Object.assign(new Error('400 bad request'), { status: 400 })],
        ['시간 예산 소진', new AgentTaskTurnTimeout(null)],
        ['토큰 상한', new AgentTaskAbort('token_limit')],
    ])('%s 는 주차하지 않고 그대로 던진다', async (_name, error) => {
        const c = ctx();
        await expect(parkForModelOutage(error, c)).rejects.toBe(error);
        expect(markParked).not.toHaveBeenCalled();
        expect(c.update).not.toHaveBeenCalled();
    });

    it('취소·종료로 중단된 실행은 주차하지 않는다', async () => {
        const ac = new AbortController(); ac.abort();
        await expect(parkForModelOutage(outage, { ...ctx(), signal: ac.signal })).rejects.toBe(outage);
        expect(markParked).not.toHaveBeenCalled();
    });

    it('예약 실행기의 처음 실행(무인 + 재실행이 붙음)은 주차하지 않는다 — 결과 반영이 모델 미도달을 다시 실행한다(종전과 같음)', async () => {
        unattended.add('t1');
        await expect(parkForModelOutage(outage, { ...ctx(), failOnModelOutage: true })).rejects.toBe(outage);
        expect(markParked).not.toHaveBeenCalled();
    });

    it('다시 도는 예약 실행(무인이지만 재실행이 붙지 않음 — 부팅 복구·주차 재개·후속)은 주차한다(종전과 같음)', async () => {
        unattended.add('t1');
        const c = ctx();
        await expect(parkForModelOutage(outage, c)).rejects.toBeInstanceOf(AgentTaskParked);
        expect(markParked).toHaveBeenCalledWith('t1', 'model_wait');
        expect(c.update).toHaveBeenCalledWith({ status: 'paused' });
    });

    it('재실행 표시만 있고 무인이 아니면 주차한다 — 둘이 함께일 때만 실패', async () => {
        await expect(parkForModelOutage(outage, { ...ctx(), failOnModelOutage: true })).rejects.toBeInstanceOf(AgentTaskParked);
        expect(markParked).toHaveBeenCalledWith('t1', 'model_wait');
    });

    it('꺼져 있으면 종전대로 실패시킨다', async () => {
        loop.MODEL_WAIT_ENABLED = false;
        await expect(parkForModelOutage(outage, ctx())).rejects.toBe(outage);
        expect(markParked).not.toHaveBeenCalled();
    });
});

describe('modelWaitAction', () => {
    it('모델이 응답하면 재개, 아니면 상한까지 기다리고 넘기면 끝낸다', () => {
        expect(modelWaitAction({ modelUp: true, waitedMs: 999_999, maxMs: 60_000 })).toBe('resume');
        expect(modelWaitAction({ modelUp: false, waitedMs: 1000, maxMs: 60_000 })).toBe('wait');
        expect(modelWaitAction({ modelUp: false, waitedMs: 60_001, maxMs: 60_000 })).toBe('expire');
    });
});

describe('probeAgentModel', () => {
    it('모델이 답하면 true, 오류면 false(던지지 않는다)', async () => {
        chat.mockResolvedValueOnce({ content: 'ok' });
        await expect(probeAgentModel()).resolves.toBe(true);
        chat.mockRejectedValueOnce(outage);
        await expect(probeAgentModel()).resolves.toBe(false);
    });
});

describe('sweepModelWaitTasks', () => {
    const row = (over: Record<string, unknown>) => ({ id: 't1', reason: 'model_wait', waited_ms: '1000', ...over });

    it('모델 대기 작업이 없으면 모델을 확인하지 않는다', async () => {
        listParkedTasks.mockResolvedValue([{ id: 'x', reason: 'hitl_parked', waited_ms: '1' }]);
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 0, expired: 0 });
        expect(chat).not.toHaveBeenCalled();
    });

    it('모델이 응답하면 재개한다(여러 건이어도 확인은 한 번, 다른 사유의 주차는 건드리지 않는다)', async () => {
        chat.mockResolvedValue({ content: 'ok' });
        listParkedTasks.mockResolvedValue([row({}), row({ id: 't2' }), { id: 'x', reason: 'device_wait', waited_ms: '1' }]);
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 2, expired: 0 });
        expect(chat).toHaveBeenCalledTimes(1);
        expect(resumeParkedTask.mock.calls.map(([id]) => id)).toEqual(['t1', 't2']);
    });

    it('앞 스윕이 끝나지 않았으면(확인 호출이 슬롯을 기다리는 중) 이번 주기는 건너뛴다 — 확인 호출이 쌓이지 않게', async () => {
        let release!: (v: unknown) => void;
        chat.mockImplementationOnce(() => new Promise((r) => { release = r; }));
        listParkedTasks.mockResolvedValue([row({})]);
        const first = sweepModelWaitTasks();
        await new Promise((r) => setImmediate(r));
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 0, expired: 0 });
        expect(chat).toHaveBeenCalledTimes(1);
        release({ content: 'ok' });
        await expect(first).resolves.toEqual({ resumed: 1, expired: 0 });
    });

    it('모델이 아직 응답하지 않고 상한 안이면 그대로 둔다', async () => {
        chat.mockRejectedValue(outage);
        listParkedTasks.mockResolvedValue([row({})]);
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 0, expired: 0 });
        expect(resumeParkedTask).not.toHaveBeenCalled();
        expect(updateAgentTask).not.toHaveBeenCalled();
        expect(endTaskOutOfRun).not.toHaveBeenCalled();
    });

    it('응답하지 않는 채 상한을 넘기면 model_wait_expired 로 실패시킨다 — 읽은 주차 표식 그대로일 때만(조건부 만료, 알림 표식은 저장소가 남긴다)', async () => {
        chat.mockRejectedValue(outage);
        listParkedTasks.mockResolvedValue([row({ waited_ms: '60001', park_event_id: '42' })]);
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 0, expired: 1 });
        expect(failParkedTask).toHaveBeenCalledWith('t1', { parkEventId: '42', reason: 'model_wait', error: 'model_wait_expired' });
        expect(updateAgentTask).not.toHaveBeenCalled();
        // 실행 밖 종료 공용 지점으로 쓴다 — 예약 작업이면 실행 안 종료와 같은 결과 반영·알림
        expect(endTaskOutOfRun.mock.calls.map((c) => c[0])).toEqual(['t1']);
    });

    it('조회·개별 처리 실패는 삼킨다', async () => {
        listParkedTasks.mockRejectedValueOnce(new Error('db'));
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 0, expired: 0 });
        chat.mockResolvedValue({ content: 'ok' });
        listParkedTasks.mockResolvedValue([row({}), row({ id: 't2' })]);
        resumeParkedTask.mockRejectedValueOnce(new Error('boom'));
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 1, expired: 0 });
    });
});

/** 하네스 A2 — 목록 조회·모델 확인 사이에 재개된(또는 다시 대기에 들어간) 작업을 옛 정보로 만료하지 않는다. */
describe('sweepModelWaitTasks — 재개·만료 경합(A2)', () => {
    it('그 사이 재개돼 조건부 만료가 0행이면 만료로 세지 않는다(덮어쓰지 않는다)', async () => {
        chat.mockRejectedValue(outage);
        failParkedTask.mockResolvedValueOnce(false);
        listParkedTasks.mockResolvedValue([{ id: 't1', reason: 'model_wait', waited_ms: '60001', park_event_id: '7' }]);
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 0, expired: 0 });
        expect(failParkedTask).toHaveBeenCalledWith('t1', expect.objectContaining({ parkEventId: '7' }));
        expect(updateAgentTask).not.toHaveBeenCalled();
    });
});

/**
 * 하네스 A3 — 모든 사유를 합쳐 오래된 200건만 읽던 조회. 저장소처럼 한도·사유·커서를 지키는 대역으로 경계를 잰다:
 * 앞에 다른 사유가 199·200·201건 있어도 모델 대기 작업이 재개된다(종전에는 200·201 에서 빠졌다).
 */
describe('sweepModelWaitTasks — 다른 사유 200건 뒤의 모델 대기(A3)', () => {
    type Row = { id: string; reason: string; waited_ms: string; cursor_updated_at: string };
    const fakeRepo = (rows: Row[]) => async (limit = 200, opts: { reason?: string; after?: { updatedAt: string; id: string } } = {}) => rows
        .filter((r) => !opts.reason || r.reason === opts.reason)
        .filter((r) => !opts.after || r.cursor_updated_at > opts.after.updatedAt || (r.cursor_updated_at === opts.after.updatedAt && r.id > opts.after.id))
        .sort((a, b) => a.cursor_updated_at.localeCompare(b.cursor_updated_at) || a.id.localeCompare(b.id))
        .slice(0, limit);
    const ts = (i: number) => `2026-12-12 10:00:${String(Math.floor(i / 100)).padStart(2, '0')}.${String(i % 100).padStart(6, '0')}+09`;

    it.each([199, 200, 201])('앞에 다른 사유 %i건 → 모델 대기 작업도 재개된다', async (n) => {
        chat.mockResolvedValue({ content: 'ok' });
        const others: Row[] = Array.from({ length: n }, (_, i) => ({ id: `h${String(i).padStart(4, '0')}`, reason: 'hitl_parked', waited_ms: '1', cursor_updated_at: ts(i) }));
        const target: Row = { id: 'mw', reason: 'model_wait', waited_ms: '1000', cursor_updated_at: ts(n + 1) };
        listParkedTasks.mockImplementation(fakeRepo([...others, target]));
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 1, expired: 0 });
        expect(resumeParkedTask).toHaveBeenCalledWith('mw');
    });
});

/** 하네스 A4 — 기본 모델 하나로 전체 재개를 판단하던 것. 작업이 실제로 쓸 모델마다 확인한다. */
describe('sweepModelWaitTasks — 작업 모델별 확인(A4)', () => {
    const extChat = jest.fn();
    const external = { providerId: 'ext', modelId: 'ext-model', fullId: 'ext:ext-model', client: { derive: () => ({ chat: (...a: unknown[]) => extChat(...a) }) } };

    beforeEach(() => {
        extChat.mockReset();
        resolveRole.mockImplementation(async (_role: string, userId: string) => (userId === 'u-ext' ? external
            : { providerId: 'local-llm', modelId: 'agent-model', fullId: 'local-llm:agent-model', client: { derive: () => ({ chat: (...a: unknown[]) => chat(...a) }) } }));
        getAgentTask.mockResolvedValue({ id: 'x', goal: '보고서 정리', executor: 'sandbox' });
    });

    it('기본 모델만 응답하면 외부 모델 작업은 재개하지 않는다(실제로 쓸 모델이 아직 죽어 있다)', async () => {
        chat.mockResolvedValue({ content: 'ok' });
        extChat.mockRejectedValue(outage);
        listParkedTasks.mockResolvedValue([
            { id: 't-local', user_id: 'u-local', reason: 'model_wait', waited_ms: '1000' },
            { id: 't-ext', user_id: 'u-ext', reason: 'model_wait', waited_ms: '1000' },
        ]);
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 1, expired: 0 });
        expect(resumeParkedTask.mock.calls.map(([id]) => id)).toEqual(['t-local']);
    });

    it('외부 모델만 응답하면 외부 모델 작업만 재개한다', async () => {
        chat.mockRejectedValue(outage);
        extChat.mockResolvedValue({ content: 'ok' });
        listParkedTasks.mockResolvedValue([
            { id: 't-local', user_id: 'u-local', reason: 'model_wait', waited_ms: '1000' },
            { id: 't-ext', user_id: 'u-ext', reason: 'model_wait', waited_ms: '1000' },
        ]);
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 1, expired: 0 });
        expect(resumeParkedTask.mock.calls.map(([id]) => id)).toEqual(['t-ext']);
    });

    it('같은 모델을 쓰는 작업끼리는 확인을 한 번만 한다', async () => {
        extChat.mockResolvedValue({ content: 'ok' });
        listParkedTasks.mockResolvedValue([
            { id: 'a', user_id: 'u-ext', reason: 'model_wait', waited_ms: '1' },
            { id: 'b', user_id: 'u-ext', reason: 'model_wait', waited_ms: '1' },
        ]);
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 2, expired: 0 });
        expect(extChat).toHaveBeenCalledTimes(1);
    });

    it('이미지 입력을 못 받는 외부 모델로 배정된 이미지 작업은 내부 기본 모델로 판단한다(작업 시작과 같은 규칙)', async () => {
        chat.mockResolvedValue({ content: 'ok' });
        extChat.mockRejectedValue(outage);
        vision.mockReturnValue(false);
        getAgentTask.mockResolvedValue({ id: 't-img', goal: '그림 설명', executor: 'sandbox', input_images: ['data:image/png;base64,AAAA'] });
        listParkedTasks.mockResolvedValue([{ id: 't-img', user_id: 'u-ext', reason: 'model_wait', waited_ms: '1000' }]);
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 1, expired: 0 });
        expect(extChat).not.toHaveBeenCalled();
        vision.mockReturnValue(undefined);
    });

    it('재개 → 진행 없이 다시 대기하면 대기 시간을 처음부터 다시 재지 않는다 — 진행 없는 첫 대기부터 잰 시간으로 만료', async () => {
        chat.mockRejectedValue(outage);
        listParkedTasks.mockResolvedValue([{ id: 't1', reason: 'model_wait', waited_ms: '1000', model_wait_total_ms: '60001', park_event_id: '9' }]);
        await expect(sweepModelWaitTasks()).resolves.toEqual({ resumed: 0, expired: 1 });
    });
});

it('대기 상한 초과는 모델 호출 오류로 분류한다', () => {
    expect(classifyAgentTaskFailure(AGENT_TASK_MODEL_WAIT_EXPIRED_ERROR)).toBe('llm_error');
});
