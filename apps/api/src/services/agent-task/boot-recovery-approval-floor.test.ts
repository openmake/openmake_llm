/**
 * 부팅 복구도 조직 승인 하한(129)을 지난다.
 *  - 체크포인트에서 이어 가면 저장된 정책에 하한을 건다(하한이 없으면 저장값 그대로 — 서비스가 되살리던 값과 같다).
 *  - 대기열 증발분(queued)·첫 체크포인트 전 중단은 처음부터 다시 디스패치한다 — 그래도 저장된 정책에 하한을 건다(대기열 작업은
 *    디스패치가 대기열에 넣을 때 요청 정책을 남겼다). 종전엔 저장값을 무시해 실행기 기본값으로 돌았다. 저장값이 없을 때만 기본값.
 *  - 디스패치에 같은 정책과 재개 여부를 싣는다(행 저장은 디스패치가 한다).
 *  - 추론 수준도 저장값으로 돈다 — 대기열 증발분·첫 체크포인트 전 중단도(종전엔 off). 실행은 재개가 아니면 저장값을 보지 않으므로 입력으로 넘긴다.
 * 하한 계산 자체는 __tests__/org-approval-floor.test.ts 가 본다.
 */
const interrupted: unknown[] = [];
const getAgentTask = jest.fn(async (_id: string): Promise<unknown> => undefined); // 게시(schedule-run-inputs)가 끝난 작업을 다시 읽는다
jest.mock('../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ updateAgentTask: jest.fn(async () => undefined), getLatestAgentTaskStep: jest.fn(async () => null), getUserById: jest.fn(async () => ({ role: 'user' })), getAgentTask }),
    getPool: () => ({}),
}));
// 예약 전용 입력(schedule-run-inputs) — 행의 예약 id 로 찾는 예약과 게시
const scheduleRepo = {
    get: jest.fn(), isSupersededRun: jest.fn(async () => false),
    recordRunSuccess: jest.fn(async () => undefined), recordRunFailure: jest.fn(async () => undefined), scheduleRetry: jest.fn(async () => undefined),
};
jest.mock('../../data/repositories/agent-task-schedule-repository', () => ({ AgentTaskScheduleRepository: jest.fn(() => scheduleRepo) }));
const publishScheduleOutput = jest.fn(async (_slug: string, _ws?: string): Promise<string | null> => null);
jest.mock('./schedule-publish', () => ({ publishScheduleOutput: (slug: string, ws?: string) => publishScheduleOutput(slug, ws) }));
jest.mock('../../data/repositories/agent-task-repository', () => ({
    AgentTaskRepository: jest.fn().mockImplementation(() => ({ getInterruptedAgentTasks: async () => interrupted, claimAgentTaskForRecovery: jest.fn(async () => true) })),
}));
jest.mock('../../data/repositories/agent-task-lease-repository', () => ({
    AgentTaskLeaseRepository: jest.fn().mockImplementation(() => ({ listExpiredLeaseTasks: async () => [], takeOverExpiredLease: jest.fn(async () => true) })),
}));
let mockHasTrace = true; // 실행 흔적 — false 면 첫 체크포인트 전 중단을 처음부터 다시 실행한다(하네스 R1)
jest.mock('../../data/repositories/agent-task-run-repository', () => ({
    ...jest.requireActual('../../data/repositories/agent-task-run-repository'),
    AgentTaskRunRepository: jest.fn().mockImplementation(() => ({
        countRecoveriesWithoutProgress: jest.fn(async () => 0), failRecoveryLimit: jest.fn(async () => true), hasExecutionTrace: jest.fn(async () => mockHasTrace),
    })),
}));
jest.mock('../../config/runtime-limits', () => ({
    ...jest.requireActual('../../config/runtime-limits'),
    AGENT_TASK_LIMITS: {
        BOOT_RECOVERY_ENABLED: true, BOOT_RECOVERY_WINDOW_MS: 60_000, LEASE_ENABLED: true, LEASE_MS: 60_000, RECOVERY_MAX_ATTEMPTS: 3,
        SCHEDULE_TOTAL_TIMEOUT_MS: jest.requireActual('../../config/runtime-limits').AGENT_TASK_LIMITS.SCHEDULE_TOTAL_TIMEOUT_MS,
    },
}));
jest.mock('../../config/local-bridge', () => ({ LOCAL_BRIDGE: { ENABLED: false, DEVICE_WAIT_ENABLED: true } }));
jest.mock('../../data/repositories/agent-task-park-repository', () => ({ AgentTaskParkRepository: jest.fn().mockImplementation(() => ({ parkForDeviceRecovery: jest.fn(async () => true) })) }));
jest.mock('./hitl-park', () => ({ resumeParkedTask: jest.fn(async () => false) }));
const execute = jest.fn(async (_input: Record<string, unknown>) => undefined);
jest.mock('../AgentTaskService', () => ({
    AgentTaskService: Object.assign(jest.fn().mockImplementation(() => ({ execute })), { isRunning: () => false }),
}));
const dispatched: Array<{ persist?: unknown }> = [];
jest.mock('./task-queue', () => ({
    dispatchAgentTask: async (entry: { run: () => Promise<void>; persist?: unknown }) => { dispatched.push(entry); await entry.run(); return 'started'; },
    getAgentTaskQueue: () => ({ has: () => false }),
}));
jest.mock('../../monitoring/agent-task-alerts', () => ({ ...jest.requireActual('../../monitoring/agent-task-alerts'), sendAgentTaskAlert: jest.fn(async () => undefined) }));
const withOrgApprovalFloor = jest.fn();
jest.mock('./org-approval-floor', () => ({ withOrgApprovalFloor: (...a: unknown[]) => withOrgApprovalFloor(...a) }));

import { recoverInterruptedAgentTasks } from './boot-recovery';
import { getScheduleSilentNote } from '../../prompts/agent-task-schedule';

const base = { id: 't1', user_id: 'u1', goal: '목표', max_turns: 10, executor: 'server', input_files: null, input_images: null, approval_policy: 'none' };
const checkpoint = { conversation: [{ role: 'user', content: 'x' }], completedTurn: 2 };
const input = () => execute.mock.calls[0][0];

beforeEach(() => {
    interrupted.length = 0;
    dispatched.length = 0;
    mockHasTrace = true;
    jest.clearAllMocks();
    withOrgApprovalFloor.mockImplementation(async (_u: string, requested?: string) => requested);
});

describe('recoverInterruptedAgentTasks — 조직 승인 하한', () => {
    it('체크포인트에서 이어 가면 저장된 정책·실행기를 하한 함수에 넘기고 그 결과로 재개한다', async () => {
        interrupted.push({ ...base, status: 'failed', checkpoint });
        withOrgApprovalFloor.mockResolvedValue('high-risk');
        await expect(recoverInterruptedAgentTasks()).resolves.toMatchObject({ resumed: 1 });
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', 'none', 'server');
        expect(input()).toMatchObject({ approvalPolicy: 'high-risk', resume: expect.objectContaining({ fromTurn: 3 }) });
        expect(dispatched[0].persist).toStrictEqual({ approvalPolicy: 'high-risk', thinkingLevel: undefined, resume: true });
    });

    it('하한이 없으면 저장값 그대로 이어 간다', async () => {
        interrupted.push({ ...base, status: 'failed', checkpoint });
        await recoverInterruptedAgentTasks();
        expect(input()).toMatchObject({ approvalPolicy: 'none' });
    });

    it('대기열 증발분은 처음부터 — 저장된 정책으로 하한 함수를 부르고 그 결과로 실행한다', async () => {
        interrupted.push({ ...base, status: 'queued', checkpoint: null });
        withOrgApprovalFloor.mockResolvedValue('high-risk');
        await recoverInterruptedAgentTasks();
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', 'none', 'server');
        expect(input()).toMatchObject({ approvalPolicy: 'high-risk' });
        expect(input().resume).toBeUndefined();
        expect(dispatched[0].persist).toStrictEqual({ approvalPolicy: 'high-risk', thinkingLevel: undefined, resume: false });
    });

    it('처음부터 다시 디스패치하고 하한이 없으면 저장값 그대로(종전엔 정책 없이 실행기 기본값)', async () => {
        interrupted.push({ ...base, status: 'queued', checkpoint: null });
        await recoverInterruptedAgentTasks();
        expect(input().approvalPolicy).toBe('none');
    });

    it('처음부터 다시 디스패치하는데 저장값이 없으면 정책 없이(실행기 기본값)', async () => {
        interrupted.push({ ...base, status: 'queued', checkpoint: null, approval_policy: null });
        await recoverInterruptedAgentTasks();
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', undefined, 'server');
        expect(input().approvalPolicy).toBeUndefined();
    });
});

describe('recoverInterruptedAgentTasks — 추론 수준', () => {
    it('대기열 증발분은 처음부터 — 디스패치가 남긴 요청 수준으로 돈다(종전엔 off)', async () => {
        interrupted.push({ ...base, status: 'queued', checkpoint: null, thinking_level: 'high' });
        await recoverInterruptedAgentTasks();
        expect(input()).toMatchObject({ thinkingLevel: 'high' });
        expect(input().resume).toBeUndefined();
        expect(dispatched[0].persist).toMatchObject({ thinkingLevel: 'high', resume: false });
    });

    it('첫 체크포인트 전 중단(처음부터 다시 실행)도 저장된 수준으로', async () => {
        interrupted.push({ ...base, status: 'running', checkpoint: null, thinking_level: 'low' });
        mockHasTrace = false;
        await expect(recoverInterruptedAgentTasks()).resolves.toMatchObject({ resumed: 1 });
        expect(input()).toMatchObject({ thinkingLevel: 'low' });
        expect(input().resume).toBeUndefined();
    });

    it('체크포인트에서 이어 가도 저장된 수준을 입력으로 넘긴다', async () => {
        interrupted.push({ ...base, status: 'failed', checkpoint, thinking_level: 'medium' });
        await recoverInterruptedAgentTasks();
        expect(input()).toMatchObject({ thinkingLevel: 'medium', resume: expect.objectContaining({ fromTurn: 3 }) });
    });

    it('저장값이 없으면 정하지 않는다(off)', async () => {
        interrupted.push({ ...base, status: 'queued', checkpoint: null, thinking_level: null });
        await recoverInterruptedAgentTasks();
        expect(input().thinkingLevel).toBeUndefined();
    });
});

describe('recoverInterruptedAgentTasks — 무인 출처', () => {
    it.each([
        ['체크포인트 재개', { status: 'failed', checkpoint }, true],
        ['대기열 증발분', { status: 'queued', checkpoint: null }, true],
        ['첫 체크포인트 전 중단', { status: 'running', checkpoint: null }, false],
    ])('예약 작업(행의 무인 출처 schedule) — %s 도 무인 출처를 넘긴다(실행이 무인 표시를 되살린다)', async (_label, over, hasTrace) => {
        interrupted.push({ ...base, ...over, unattended_origin: 'schedule' });
        mockHasTrace = hasTrace;
        await expect(recoverInterruptedAgentTasks()).resolves.toMatchObject({ resumed: 1 });
        expect(input().unattendedOrigin).toBe('schedule');
    });

    it('사람이 만든 작업은 출처 없이 — 동작이 달라지지 않는다', async () => {
        interrupted.push({ ...base, status: 'failed', checkpoint, unattended_origin: null });
        await recoverInterruptedAgentTasks();
        expect(input().unattendedOrigin).toBeUndefined();
    });
});

describe('recoverInterruptedAgentTasks — 예약 전용 입력(235)', () => {
    const REAL_SCHEDULE_BUDGET = jest.requireActual('../../config/runtime-limits').AGENT_TASK_LIMITS.SCHEDULE_TOTAL_TIMEOUT_MS;
    const scheduled = { ...base, unattended_origin: 'schedule', schedule_id: 'sch1' };

    it.each([
        ['체크포인트 재개', { status: 'failed', checkpoint }, true],
        ['대기열 증발분', { status: 'queued', checkpoint: null }, true],
        ['첫 체크포인트 전 중단', { status: 'running', checkpoint: null }, false],
    ])('예약 작업 — %s 도 처음 실행과 같은 예약 전용 입력으로 돈다(모델 장애 즉시 실패는 싣지 않는다)', async (_label, over, hasTrace) => {
        scheduleRepo.get.mockResolvedValue({ id: 'sch1', user_id: 'u1', goal: '예약의 지금 목표', publish_slug: null });
        interrupted.push({ ...scheduled, ...over });
        mockHasTrace = hasTrace;
        await expect(recoverInterruptedAgentTasks()).resolves.toMatchObject({ resumed: 1 });
        expect(scheduleRepo.get).toHaveBeenCalledWith('sch1');
        expect(input()).toMatchObject({ goal: '목표' + getScheduleSilentNote(), totalTimeoutMs: REAL_SCHEDULE_BUDGET, unattendedOrigin: 'schedule' });
        expect(input().failOnModelOutage).toBeUndefined();
        await expect((input().onTerminal as (t: unknown) => Promise<boolean>)({ status: 'failed', error: 'timeout' })).resolves.toBe(true);
        expect(scheduleRepo.isSupersededRun).toHaveBeenCalledWith('sch1', 't1');
        expect(scheduleRepo.recordRunFailure).toHaveBeenCalledWith('sch1', expect.objectContaining({ failures: 1 }));
    });

    it('실행이 끝나면 게시를 시도한다 — 완료된 게시 대상이면', async () => {
        scheduleRepo.get.mockResolvedValue({ id: 'sch1', user_id: 'u1', goal: 'g', publish_slug: 'daily' });
        getAgentTask.mockResolvedValue({ id: 't1', status: 'completed', workspace_path: '/ws/t1' });
        interrupted.push({ ...scheduled, status: 'failed', checkpoint });
        await recoverInterruptedAgentTasks();
        expect(publishScheduleOutput).toHaveBeenCalledWith('daily', '/ws/t1');
    });

    it('예약이 지워졌으면 예약 전용 입력 없이 종전처럼 복구한다(실패시키지 않는다)', async () => {
        scheduleRepo.get.mockResolvedValue(undefined);
        interrupted.push({ ...scheduled, status: 'failed', checkpoint });
        await expect(recoverInterruptedAgentTasks()).resolves.toMatchObject({ resumed: 1 });
        expect(input().goal).toBe('목표');
        expect(input()).not.toHaveProperty('totalTimeoutMs');
        expect(input()).not.toHaveProperty('onTerminal');
    });

    it('예약 id 가 없는 작업은 예약을 조회하지 않고 입력이 종전과 같다', async () => {
        interrupted.push({ ...base, status: 'failed', checkpoint, unattended_origin: 'schedule' }); // 235 전의 예약 작업(백필 대상 밖)도 같다
        await recoverInterruptedAgentTasks();
        expect(scheduleRepo.get).not.toHaveBeenCalled();
        expect(input().goal).toBe('목표');
        expect(Object.keys(input()).sort()).toEqual(['approvalPolicy', 'files', 'goal', 'images', 'maxTurns', 'resume', 'taskId', 'thinkingLevel', 'unattendedOrigin', 'userId', 'userRole']);
    });
});
