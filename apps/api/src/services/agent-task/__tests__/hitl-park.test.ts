/**
 * 주차 재개·스윕(F16.7) — 재개는 주차 작업만 claim 후 체크포인트로 dispatch, 스윕은 결정 도착 재개·상한 초과 실패·대기 workspace 갱신.
 */
const getAgentTask = jest.fn();
const getLatestAgentTaskStep = jest.fn(async () => ({ step_number: 2, content: '' }));
const updateAgentTask = jest.fn(async () => undefined);
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getAgentTask, getLatestAgentTaskStep, updateAgentTask }), getPool: () => ({}) }));
const claimParkedTask = jest.fn(async () => true);
const failParkedTask = jest.fn(async () => true);
const listParkedTasks = jest.fn();
jest.mock('../../../data/repositories/agent-task-repository', () => ({ AgentTaskRepository: jest.fn().mockImplementation(() => ({ claimParkedTask, listParkedTasks, failParkedTask })) }));
const expirePendingForTask = jest.fn(async () => undefined);
jest.mock('../../../data/repositories/agent-task-approval-repository', () => ({ AgentTaskApprovalRepository: jest.fn().mockImplementation(() => ({ expirePendingForTask })) }));
const execute = jest.fn(async () => undefined);
jest.mock('../../AgentTaskService', () => ({ AgentTaskService: jest.fn().mockImplementation(() => ({ execute })) }));
const dispatchAgentTask = jest.fn(async (e: { run: () => Promise<void> }) => { await e.run(); return 'started'; });
const queueHas = jest.fn((_id: string) => false);
jest.mock('../task-queue', () => ({ dispatchAgentTask: (e: { run: () => Promise<void> }) => dispatchAgentTask(e), getAgentTaskQueue: () => ({ has: queueHas, retryAfterRelease: jest.fn() }) }));
const isClosing = jest.fn((_id: string) => false);
jest.mock('../../task-sandbox/approval-gate', () => ({ getApprovalRegistry: () => ({ isClosing }) }));
jest.mock('../boot-recovery', () => ({ resolveUserRole: async () => 'user' }));
let bridgeEnabled = true;
jest.mock('../../../config/local-bridge', () => ({ LOCAL_BRIDGE: { get ENABLED() { return bridgeEnabled; }, DEVICE_WAIT_ENABLED: true, DEVICE_WAIT_MAX_MS: 60_000, TAKEOVER_WAIT_MAX_MS: 30_000 } }));
const getDevice = jest.fn();
jest.mock('../../local-bridge/registry', () => ({ getLocalBridgeRegistry: () => ({ getDevice }) }));
const getParkReason = jest.fn(async (_id: string): Promise<string | null> => null);
jest.mock('../../../data/repositories/agent-task-park-repository', () => ({ AgentTaskParkRepository: jest.fn().mockImplementation(() => ({ getParkReason })) }));
const utimes = jest.fn(async () => undefined);
jest.mock('fs/promises', () => ({ utimes: (...a: unknown[]) => utimes(...(a as [])) }));
// 실행 밖 종료 공용 지점 — 쓰기를 그대로 돌리고 어느 작업에 불렸는지만 본다(후처리는 out-of-run-terminal.test)
const endTaskOutOfRun = jest.fn(async (_id: string, write: () => Promise<boolean>) => write());
jest.mock('../out-of-run-terminal', () => ({ endTaskOutOfRun: (id: string, w: () => Promise<boolean>) => endTaskOutOfRun(id, w) }));

import { resumeParkedTask, sweepParkedTasks, expireParkedTasks, AGENT_TASK_PARK_EXPIRED_ERROR } from '../hitl-park';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';

const parkedTask = {
    id: 't1', user_id: 'u1', goal: 'g', status: 'paused', max_turns: 10, priority: 2, executor: 'sandbox',
    checkpoint: { conversation: [{ role: 'user', content: 'g' }], completedTurn: 3 }, plan: [{ text: 'a', status: 'in_progress' }],
    input_files: null, input_images: null,
};

beforeEach(() => { jest.clearAllMocks(); bridgeEnabled = true; claimParkedTask.mockResolvedValue(true); queueHas.mockReturnValue(false); isClosing.mockReturnValue(false); });

describe('resumeParkedTask', () => {
    it('주차 작업을 claim 하고 체크포인트 다음 턴부터 같은 우선순위로 재개한다', async () => {
        getAgentTask.mockResolvedValue(parkedTask);
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        // claim 이 같은 문장에서 소유권을 쓴다 — claim 과 running 사이에서 죽어도 소유권 점검이 가져간다(2026-10-22 R2)
        expect(claimParkedTask).toHaveBeenCalledWith('t1', AGENT_TASK_LIMITS.LEASE_ENABLED ? { owner: expect.any(String), leaseMs: AGENT_TASK_LIMITS.LEASE_MS } : undefined);
        expect(dispatchAgentTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: 't1', userId: 'u1', priority: 2 }));
        expect(execute).toHaveBeenCalledWith(expect.objectContaining({
            taskId: 't1', resume: expect.objectContaining({ fromTurn: 4, fromStep: 3, plan: parkedTask.plan }),
        }));
    });

    // 소유권 컬럼이 아직 없는 DB(176 적용 전) — 소유권을 쓰는 claim 이 실패하면 소유권 없이 다시 claim 한다(boot-recovery 와 같은 폴백)
    it('소유권을 쓰는 claim 이 실패하면 소유권 없이 다시 claim 해 재개를 이어간다', async () => {
        expect(AGENT_TASK_LIMITS.LEASE_ENABLED).toBe(true); // 기본 설정
        getAgentTask.mockResolvedValue(parkedTask);
        claimParkedTask.mockRejectedValueOnce(new Error('column "lease_owner" does not exist'));
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        expect(claimParkedTask).toHaveBeenCalledTimes(2);
        expect(claimParkedTask).toHaveBeenNthCalledWith(1, 't1', { owner: expect.any(String), leaseMs: AGENT_TASK_LIMITS.LEASE_MS });
        expect(claimParkedTask).toHaveBeenNthCalledWith(2, 't1');
        expect(dispatchAgentTask).toHaveBeenCalledTimes(1);
    });

    it('paused 가 아니거나 체크포인트가 없거나 claim 에 지면 재개하지 않는다', async () => {
        getAgentTask.mockResolvedValueOnce({ ...parkedTask, status: 'running' });
        await expect(resumeParkedTask('t1')).resolves.toBe(false);
        getAgentTask.mockResolvedValueOnce({ ...parkedTask, checkpoint: null });
        await expect(resumeParkedTask('t1')).resolves.toBe(false);
        getAgentTask.mockResolvedValueOnce(parkedTask);
        claimParkedTask.mockResolvedValueOnce(false);
        await expect(resumeParkedTask('t1')).resolves.toBe(false);
        expect(dispatchAgentTask).not.toHaveBeenCalled();
    });

    it('주차 직전 실행이 아직 큐 자리를 쥐고 있으면(종료 정리 중) claim 하지 않고 주차를 유지한다 — 스윕이 다시 시도', async () => {
        getAgentTask.mockResolvedValue(parkedTask);
        queueHas.mockReturnValue(true);
        await expect(resumeParkedTask('t1')).resolves.toBe(false);
        expect(queueHas).toHaveBeenCalledWith('t1');
        expect(claimParkedTask).not.toHaveBeenCalled();
        expect(dispatchAgentTask).not.toHaveBeenCalled();
    });

    it('취소 라우트가 승인 정리(closeTask)를 기다리는 동안에는 claim 하지 않는다 — 취소된 작업이 다시 돌지 않게', async () => {
        getAgentTask.mockResolvedValue(parkedTask);
        isClosing.mockReturnValue(true);
        await expect(resumeParkedTask('t1')).resolves.toBe(false);
        expect(isClosing).toHaveBeenCalledWith('t1');
        expect(claimParkedTask).not.toHaveBeenCalled();
        expect(dispatchAgentTask).not.toHaveBeenCalled();
    });

    it('로컬 실행 작업은 디바이스가 연결돼 있을 때만 재개(claim 전에 판단)', async () => {
        getAgentTask.mockResolvedValue({ ...parkedTask, executor: 'local', device_id: 'd1' });
        getDevice.mockReturnValueOnce(undefined);
        await expect(resumeParkedTask('t1')).resolves.toBe(false);
        expect(claimParkedTask).not.toHaveBeenCalled();
        getDevice.mockReturnValueOnce({ id: 'd1' });
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        expect(execute).toHaveBeenCalledWith(expect.objectContaining({ executor: 'local', deviceId: 'd1' }));
    });
});

describe('sweepParkedTasks', () => {
    it('결정 도착은 재개, 대기 상한 초과는 실패, 대기 중은 workspace mtime 갱신', async () => {
        listParkedTasks.mockResolvedValue([
            { id: 't1', workspace_path: '/ws/t1', has_decision: true, has_live_pending: false },
            { id: 't2', workspace_path: '/ws/t2', has_decision: false, has_live_pending: false },
            { id: 't3', workspace_path: '/ws/t3', has_decision: false, has_live_pending: true },
            { id: 't4', workspace_path: null, has_decision: false, has_live_pending: true },
        ]);
        getAgentTask.mockResolvedValue(parkedTask);
        await expect(sweepParkedTasks()).resolves.toEqual({ resumed: 1, expired: 1, touched: 1 });
        // 실행 루프 밖의 종료 — 알림 표식을 남겨 주기 점검이 사용자에게 알리게 한다(174)
        expect(failParkedTask).toHaveBeenCalledWith('t2', expect.objectContaining({ error: AGENT_TASK_PARK_EXPIRED_ERROR }));
        // 실행 밖 종료 공용 지점으로 쓴다 — 예약 작업이면 실행 안 종료와 같은 결과 반영·알림(만료한 작업에만 한 번)
        expect(endTaskOutOfRun.mock.calls.map((c) => c[0])).toEqual(['t2']);
        expect(utimes).toHaveBeenCalledWith('/ws/t3', expect.any(Date), expect.any(Date));
    });

    it('조회·개별 처리 실패는 삼킨다', async () => {
        listParkedTasks.mockRejectedValueOnce(new Error('db'));
        await expect(sweepParkedTasks()).resolves.toEqual({ resumed: 0, expired: 0, touched: 0 });
        listParkedTasks.mockResolvedValueOnce([{ id: 't2', workspace_path: null, has_decision: false, has_live_pending: false }]);
        failParkedTask.mockRejectedValueOnce(new Error('boom'));
        await expect(sweepParkedTasks()).resolves.toEqual({ resumed: 0, expired: 0, touched: 0 });
    });
});

describe('기기 대기(device_wait) 재개·스윕', () => {
    const waiting = { ...parkedTask, executor: 'local', device_id: 'd1' };

    it('체크포인트가 없는 기기 대기 작업은 기기가 연결되면 처음부터 다시 시작한다', async () => {
        getAgentTask.mockResolvedValue({ ...waiting, checkpoint: null });
        getDevice.mockReturnValue({ deviceId: 'd1' });
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        const arg = (execute.mock.calls[0] as unknown as [Record<string, unknown>])[0];
        expect(arg).toMatchObject({ taskId: 't1', executor: 'local', deviceId: 'd1' });
        expect('resume' in arg).toBe(false);
    });

    it('체크포인트가 없는 서버 샌드박스 작업은 종전대로 재개하지 않는다', async () => {
        getAgentTask.mockResolvedValue({ ...parkedTask, checkpoint: null });
        await expect(resumeParkedTask('t1')).resolves.toBe(false);
    });

    it('스윕 — 기기가 연결됐으면 재개한다(승인 여부와 무관)', async () => {
        listParkedTasks.mockResolvedValue([{ id: 't1', workspace_path: null, reason: 'device_wait', waited_ms: '5000', has_decision: false, has_live_pending: false }]);
        getAgentTask.mockResolvedValue(waiting);
        getDevice.mockReturnValue({ deviceId: 'd1' });
        await expect(sweepParkedTasks()).resolves.toMatchObject({ resumed: 1, expired: 0 });
        expect(expirePendingForTask).not.toHaveBeenCalled();
        expect(updateAgentTask).not.toHaveBeenCalled();
    });

    it('스윕 — 기기가 없고 상한 안이면 그대로 둔다(승인 만료로 실패시키지 않는다)', async () => {
        listParkedTasks.mockResolvedValue([{ id: 't1', workspace_path: null, reason: 'device_wait', waited_ms: '5000', has_decision: false, has_live_pending: false }]);
        getAgentTask.mockResolvedValue(waiting);
        getDevice.mockReturnValue(undefined);
        await expect(sweepParkedTasks()).resolves.toMatchObject({ resumed: 0, expired: 0 });
        expect(updateAgentTask).not.toHaveBeenCalled();
        expect(expirePendingForTask).not.toHaveBeenCalled();
    });

    it('스윕 — 기기가 없는 채 상한을 넘기면 device_wait_expired 로 실패시킨다', async () => {
        listParkedTasks.mockResolvedValue([{ id: 't1', workspace_path: null, reason: 'device_wait', waited_ms: '60001', has_decision: false, has_live_pending: false }]);
        getAgentTask.mockResolvedValue(waiting);
        getDevice.mockReturnValue(undefined);
        await expect(sweepParkedTasks()).resolves.toMatchObject({ resumed: 0, expired: 1 });
        expect(failParkedTask).toHaveBeenCalledWith('t1', expect.objectContaining({ error: 'device_wait_expired' }));
    });
});

describe('브라우저 넘겨받기(browser_takeover) 스윕', () => {
    const waiting = { ...parkedTask, executor: 'local', device_id: 'd1' };
    const row = (waited: string) => ({ id: 't1', user_id: 'u1', device_id: 'd1', workspace_path: null, reason: 'browser_takeover', waited_ms: waited, has_decision: false, has_live_pending: false });

    it('기기가 아직 넘겨받은 상태면 재개하지 않는다(다시 주차되며 대기 시간이 초기화되지 않게)', async () => {
        listParkedTasks.mockResolvedValue([row('5000')]);
        getAgentTask.mockResolvedValue(waiting);
        getDevice.mockReturnValue({ deviceId: 'd1', browserUserControl: true });
        await expect(sweepParkedTasks()).resolves.toMatchObject({ resumed: 0, expired: 0 });
        expect(claimParkedTask).not.toHaveBeenCalled();
        expect(updateAgentTask).not.toHaveBeenCalled();
    });

    it('돌려줬거나 상태를 모르는 기기(알림을 놓침)면 재개를 시도한다', async () => {
        listParkedTasks.mockResolvedValue([row('5000')]);
        getAgentTask.mockResolvedValue(waiting);
        getDevice.mockReturnValue({ deviceId: 'd1' });
        await expect(sweepParkedTasks()).resolves.toMatchObject({ resumed: 1, expired: 0 });
        expect(getDevice).toHaveBeenCalledWith('u1', 'd1');
    });

    it('넘겨받은 채 상한을 넘기면 browser_takeover_expired 로 실패시킨다', async () => {
        listParkedTasks.mockResolvedValue([row('30001')]);
        getAgentTask.mockResolvedValue(waiting);
        getDevice.mockReturnValue({ deviceId: 'd1', browserUserControl: true });
        await expect(sweepParkedTasks()).resolves.toMatchObject({ resumed: 0, expired: 1 });
        expect(failParkedTask).toHaveBeenCalledWith('t1', expect.objectContaining({ error: 'browser_takeover_expired' }));
    });
});

describe('expireParkedTasks — 상한 초과 판정만 따로 자주(재개·workspace 갱신은 하지 않는다)', () => {
    const row = (p: Record<string, unknown>) => ({ workspace_path: '/ws/x', user_id: 'u1', device_id: 'd1', has_decision: false, has_live_pending: false, ...p });
    // 'd1' = 연결돼 있고 넘겨받은 상태, 'back' = 연결돼 있고 돌려받은 상태, 그 밖 = 미연결
    const devices = (_u: string, id?: string) => (id === 'd1' ? { deviceId: 'd1', browserUserControl: true } : id === 'back' ? { deviceId: 'back' } : undefined);

    it('세 주차 사유 모두 상한을 넘긴 것을 실패로 바꾼다', async () => {
        listParkedTasks.mockResolvedValue([
            row({ id: 'd', reason: 'device_wait', waited_ms: '60001', device_id: 'gone' }),
            row({ id: 'b', reason: 'browser_takeover', waited_ms: '30001' }),
            row({ id: 'h', reason: 'hitl_parked', waited_ms: '1' }),
        ]);
        getDevice.mockImplementation(devices);
        await expect(expireParkedTasks()).resolves.toEqual({ expired: 3 });
        expect(failParkedTask).toHaveBeenCalledWith('d', expect.objectContaining({ error: 'device_wait_expired' }));
        expect(failParkedTask).toHaveBeenCalledWith('b', expect.objectContaining({ error: 'browser_takeover_expired' }));
        expect(failParkedTask).toHaveBeenCalledWith('h', expect.objectContaining({ error: AGENT_TASK_PARK_EXPIRED_ERROR }));
        // 기기 대기·브라우저 인계·질문 주차 만료 모두 실행 밖 종료 공용 지점으로 쓴다
        expect(endTaskOutOfRun.mock.calls.map((c) => c[0])).toEqual(['d', 'b', 'h']);
    });

    it('상한 안·재개 가능한 작업은 건드리지 않고, 재개 시도·workspace 갱신도 하지 않는다', async () => {
        listParkedTasks.mockResolvedValue([
            row({ id: 'd-in', reason: 'device_wait', waited_ms: '5000', device_id: 'gone' }),
            row({ id: 'd-conn', reason: 'device_wait', waited_ms: '60001' }), // 기기 연결됨 — 재개는 연결 즉시 경로·본 스윕 몫
            row({ id: 'b-in', reason: 'browser_takeover', waited_ms: '5000' }),
            row({ id: 'b-back', reason: 'browser_takeover', waited_ms: '30001', device_id: 'back' }), // 돌려받음 — 재개 대상
            row({ id: 'h-dec', reason: 'hitl_parked', has_decision: true }),
            row({ id: 'h-live', reason: 'hitl_parked', has_live_pending: true }),
        ]);
        getDevice.mockImplementation(devices);
        await expect(expireParkedTasks()).resolves.toEqual({ expired: 0 });
        expect(updateAgentTask).not.toHaveBeenCalled();
        expect(expirePendingForTask).not.toHaveBeenCalled();
        expect(claimParkedTask).not.toHaveBeenCalled();
        expect(getAgentTask).not.toHaveBeenCalled();
        expect(utimes).not.toHaveBeenCalled();
        expect(endTaskOutOfRun).not.toHaveBeenCalled();
    });

    it('조회·개별 처리 실패는 삼킨다', async () => {
        listParkedTasks.mockRejectedValueOnce(new Error('db'));
        await expect(expireParkedTasks()).resolves.toEqual({ expired: 0 });
        listParkedTasks.mockResolvedValueOnce([row({ id: 'h', reason: 'hitl_parked' })]);
        failParkedTask.mockRejectedValueOnce(new Error('boom'));
        await expect(expireParkedTasks()).resolves.toEqual({ expired: 0 });
    });
});

// 모델 서버가 한동안 응답하지 못해 멈춘 작업 — 재개·만료는 전용 스윕(model-wait)이 맡는다
describe('모델 대기(model_wait) — 주차 스윕은 건드리지 않는다', () => {
    const row = (over: Record<string, unknown>) => ({ id: 't1', user_id: 'u1', device_id: null, workspace_path: '/w/t1', reason: 'model_wait', waited_ms: '999999999', has_decision: false, has_live_pending: false, ...over });
    beforeEach(() => { getAgentTask.mockResolvedValue(parkedTask); getParkReason.mockResolvedValue(null); });

    it('본 스윕 — 승인 만료로 실패시키지도, 재개하지도 않는다(작업 공간만 유지한다)', async () => {
        listParkedTasks.mockResolvedValue([row({})]);
        await expect(sweepParkedTasks()).resolves.toMatchObject({ resumed: 0, expired: 0, touched: 1 });
        expect(updateAgentTask).not.toHaveBeenCalled();
        expect(expirePendingForTask).not.toHaveBeenCalled();
        expect(claimParkedTask).not.toHaveBeenCalled();
        expect(utimes).toHaveBeenCalledWith('/w/t1', expect.any(Date), expect.any(Date));
    });

    it('만료 전용 스윕 — 건드리지 않는다', async () => {
        listParkedTasks.mockResolvedValue([row({})]);
        await expect(expireParkedTasks()).resolves.toEqual({ expired: 0 });
        expect(updateAgentTask).not.toHaveBeenCalled();
        expect(expirePendingForTask).not.toHaveBeenCalled();
    });

    it('첫 턴에서 멈춰 체크포인트가 없는 모델 대기 작업은 처음부터 다시 시작한다', async () => {
        getAgentTask.mockResolvedValue({ ...parkedTask, checkpoint: null });
        getParkReason.mockResolvedValue('model_wait');
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        expect((execute.mock.calls[0] as unknown[])[0]).not.toHaveProperty('resume');
    });
});

it.each([sweepParkedTasks, expireParkedTasks])('does not expire a resumed or reparked task (%#)', async run => {
    listParkedTasks.mockResolvedValueOnce([{ id: 'race', reason: 'hitl_parked', park_event_id: '92', has_decision: false, has_live_pending: false }]);
    failParkedTask.mockResolvedValueOnce(false);
    expect((await run()).expired).toBe(0);
    expect(failParkedTask).toHaveBeenCalledWith('race', expect.objectContaining({ parkEventId: '92', reason: 'hitl_parked' }));
    expect(expirePendingForTask).not.toHaveBeenCalled();
    expect(updateAgentTask).not.toHaveBeenCalled();
});
