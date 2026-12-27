/**
 * 주차 재개(승인 답·기기 대기·모델 대기)도 조직 승인 하한(129)을 지난다.
 *  - 체크포인트에서 이어 가면 저장된 정책에 하한을 건다(하한이 없으면 저장값 그대로 — 서비스가 되살리던 값과 같다).
 *  - 체크포인트 없이 처음부터 다시 시작해도(기기·모델 대기) 저장된 정책에 하한을 건다 — 종전엔 저장값을 무시해 실행기 기본값으로
 *    돌았다(none 으로 시작한 작업이 설치본 기본값 all 로). 저장값이 없을 때만 정하지 않은 값(실행기 기본값).
 *  - 디스패치에 같은 정책과 재개 여부를 싣는다(행 저장은 디스패치가 한다).
 *  - 추론 수준도 저장값으로 돈다 — 처음부터 다시 시작해도(종전엔 off). 실행은 재개가 아니면 저장값을 보지 않으므로 입력으로 넘긴다.
 * 하한 계산 자체는 org-approval-floor.test.ts 가 본다.
 */
const getAgentTask = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getAgentTask, getLatestAgentTaskStep: jest.fn(async () => null), updateAgentTask: jest.fn() }), getPool: () => ({}) }));
jest.mock('../../../data/repositories/agent-task-repository', () => ({ AgentTaskRepository: jest.fn().mockImplementation(() => ({ claimParkedTask: jest.fn(async () => true) })) }));
const execute = jest.fn(async (_input: Record<string, unknown>) => undefined);
jest.mock('../../AgentTaskService', () => ({ AgentTaskService: jest.fn().mockImplementation(() => ({ execute })) }));
const dispatched: Array<{ persist?: unknown }> = [];
jest.mock('../task-queue', () => ({
    dispatchAgentTask: async (e: { run: () => Promise<void>; persist?: unknown }) => { dispatched.push(e); await e.run(); return 'started'; },
    getAgentTaskQueue: () => ({ has: () => false, retryAfterRelease: jest.fn() }),
}));
jest.mock('../../task-sandbox/approval-gate', () => ({ getApprovalRegistry: () => ({ isClosing: () => false }) }));
jest.mock('../boot-recovery', () => ({ resolveUserRole: async () => 'user' }));
jest.mock('../../../config/local-bridge', () => ({ LOCAL_BRIDGE: { ENABLED: true, DEVICE_WAIT_ENABLED: true, DEVICE_WAIT_MAX_MS: 60_000, TAKEOVER_WAIT_MAX_MS: 30_000 } }));
jest.mock('../../local-bridge/registry', () => ({ getLocalBridgeRegistry: () => ({ getDevice: () => ({ deviceId: 'd1' }) }) }));
jest.mock('../../../data/repositories/agent-task-park-repository', () => ({ AgentTaskParkRepository: jest.fn().mockImplementation(() => ({ getParkReason: async () => null })) }));
const withOrgApprovalFloor = jest.fn();
jest.mock('../org-approval-floor', () => ({ withOrgApprovalFloor: (...a: unknown[]) => withOrgApprovalFloor(...a) }));
// 예약 전용 입력(schedule-run-inputs) — 행의 예약 id 로 찾는 예약과 게시
const scheduleRepo = {
    get: jest.fn(), isSupersededRun: jest.fn(async () => false),
    recordRunSuccess: jest.fn(async () => undefined), recordRunFailure: jest.fn(async () => undefined), scheduleRetry: jest.fn(async () => undefined),
};
jest.mock('../../../data/repositories/agent-task-schedule-repository', () => ({ AgentTaskScheduleRepository: jest.fn(() => scheduleRepo) }));
const publishScheduleOutput = jest.fn(async (_slug: string, _ws?: string): Promise<string | null> => null);
jest.mock('../schedule-publish', () => ({ publishScheduleOutput: (slug: string, ws?: string) => publishScheduleOutput(slug, ws) }));

import { resumeParkedTask } from '../hitl-park';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import { getScheduleSilentNote } from '../../../prompts/agent-task-schedule';

const parked = {
    id: 't1', user_id: 'u1', goal: 'g', status: 'paused', max_turns: 10, priority: 0, executor: 'sandbox', approval_policy: 'none',
    checkpoint: { conversation: [{ role: 'user', content: 'g' }], completedTurn: 3 }, plan: null, input_files: null, input_images: null,
};
const input = () => execute.mock.calls[0][0];

beforeEach(() => {
    jest.clearAllMocks();
    dispatched.length = 0;
    withOrgApprovalFloor.mockImplementation(async (_u: string, requested?: string) => requested);
});

describe('resumeParkedTask — 조직 승인 하한', () => {
    it('이어 가면 저장된 정책·실행기를 하한 함수에 넘기고 그 결과로 재개한다', async () => {
        getAgentTask.mockResolvedValue(parked);
        withOrgApprovalFloor.mockResolvedValue('high-risk');
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', 'none', 'sandbox');
        expect(input()).toMatchObject({ approvalPolicy: 'high-risk', resume: expect.objectContaining({ fromTurn: 4 }) });
        expect(dispatched[0].persist).toStrictEqual({ approvalPolicy: 'high-risk', thinkingLevel: undefined, resume: true });
    });

    it('하한이 없으면 저장값 그대로 이어 간다', async () => {
        getAgentTask.mockResolvedValue(parked);
        await resumeParkedTask('t1');
        expect(input()).toMatchObject({ approvalPolicy: 'none' });
    });

    it('체크포인트 없이 처음부터 다시 시작해도(기기 대기) 저장된 정책으로 하한 함수를 부른다', async () => {
        getAgentTask.mockResolvedValue({ ...parked, executor: 'local', checkpoint: null });
        withOrgApprovalFloor.mockResolvedValue('high-risk');
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', 'none', 'local');
        expect(input()).toMatchObject({ approvalPolicy: 'high-risk', executor: 'local' });
        expect(input().resume).toBeUndefined();
        expect(dispatched[0].persist).toStrictEqual({ approvalPolicy: 'high-risk', thinkingLevel: undefined, resume: false });
    });

    it('처음부터 다시 시작하고 하한이 없으면 저장값 그대로(종전엔 정책 없이 실행기 기본값)', async () => {
        getAgentTask.mockResolvedValue({ ...parked, executor: 'local', checkpoint: null });
        await resumeParkedTask('t1');
        expect(input().approvalPolicy).toBe('none');
    });

    it('처음부터 다시 시작하는데 저장값이 없으면 정책 없이(실행기 기본값)', async () => {
        getAgentTask.mockResolvedValue({ ...parked, executor: 'local', checkpoint: null, approval_policy: null });
        await resumeParkedTask('t1');
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', undefined, 'local');
        expect(input().approvalPolicy).toBeUndefined();
    });
});

describe('resumeParkedTask — 추론 수준', () => {
    it('처음부터 다시 시작해도(기기 대기, 체크포인트 없음) 저장된 수준으로 돈다 — 종전엔 off', async () => {
        getAgentTask.mockResolvedValue({ ...parked, executor: 'local', checkpoint: null, thinking_level: 'high' });
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        expect(input()).toMatchObject({ thinkingLevel: 'high' });
        expect(input().resume).toBeUndefined();
        // 디스패치에도 같은 값 — 처음부터 다시 시작(resume: false)이라 저장값을 그대로 다시 쓴다(비우지 않는다)
        expect(dispatched[0].persist).toMatchObject({ thinkingLevel: 'high', resume: false });
    });

    it('체크포인트에서 이어 가도 저장된 수준을 입력으로 넘긴다', async () => {
        getAgentTask.mockResolvedValue({ ...parked, thinking_level: 'medium' });
        await resumeParkedTask('t1');
        expect(input()).toMatchObject({ thinkingLevel: 'medium', resume: expect.objectContaining({ fromTurn: 4 }) });
        expect(dispatched[0].persist).toMatchObject({ thinkingLevel: 'medium', resume: true });
    });

    it('저장값이 없거나 알 수 없는 값이면 정하지 않는다(off)', async () => {
        getAgentTask.mockResolvedValue({ ...parked, executor: 'local', checkpoint: null, thinking_level: 'xhigh' });
        await resumeParkedTask('t1');
        expect(input().thinkingLevel).toBeUndefined();
    });
});

describe('resumeParkedTask — 무인 출처', () => {
    it.each([
        ['체크포인트에서 이어 감', parked],
        ['처음부터 다시 시작(기기 대기)', { ...parked, executor: 'local', checkpoint: null }],
    ])('예약 작업(행의 무인 출처 schedule)은 %s 때도 무인 출처를 넘긴다 — 실행이 무인 표시를 되살린다', async (_label, row) => {
        getAgentTask.mockResolvedValue({ ...row, unattended_origin: 'schedule' });
        await resumeParkedTask('t1');
        expect(input().unattendedOrigin).toBe('schedule');
    });

    it('트리거는 트리거 출처를, 사람이 만든 작업(NULL·알 수 없는 값)은 출처 없이', async () => {
        getAgentTask.mockResolvedValue({ ...parked, unattended_origin: 'trigger' });
        await resumeParkedTask('t1');
        expect(input().unattendedOrigin).toBe('trigger');
        execute.mockClear();
        getAgentTask.mockResolvedValue({ ...parked, unattended_origin: null });
        await resumeParkedTask('t1');
        expect(input().unattendedOrigin).toBeUndefined();
        execute.mockClear();
        getAgentTask.mockResolvedValue({ ...parked, unattended_origin: 'cron' });
        await resumeParkedTask('t1');
        expect(input().unattendedOrigin).toBeUndefined();
    });
});

describe('resumeParkedTask — 예약 전용 입력(235)', () => {
    const scheduled = { ...parked, unattended_origin: 'schedule', schedule_id: 'sch1' };

    it.each([
        ['체크포인트에서 이어 감', scheduled],
        ['처음부터 다시 시작(기기 대기)', { ...scheduled, executor: 'local', checkpoint: null }],
    ])('예약 작업은 %s 때도 처음 실행과 같은 예약 전용 입력으로 돈다 — 모델 장애 즉시 실패는 싣지 않는다', async (_label, row) => {
        scheduleRepo.get.mockResolvedValue({ id: 'sch1', user_id: 'u1', goal: '예약의 지금 목표', publish_slug: null });
        getAgentTask.mockResolvedValue(row);
        await resumeParkedTask('t1');
        expect(scheduleRepo.get).toHaveBeenCalledWith('sch1');
        expect(input()).toMatchObject({ goal: 'g' + getScheduleSilentNote(), totalTimeoutMs: AGENT_TASK_LIMITS.SCHEDULE_TOTAL_TIMEOUT_MS, unattendedOrigin: 'schedule' });
        expect(input().failOnModelOutage).toBeUndefined();
        // 종료 결과 반영도 붙는다 — 이 작업의 결과를 그 예약에
        await expect((input().onTerminal as (t: unknown) => Promise<boolean>)({ status: 'completed' })).resolves.toBe(true);
        expect(scheduleRepo.isSupersededRun).toHaveBeenCalledWith('sch1', 't1');
        expect(scheduleRepo.recordRunSuccess).toHaveBeenCalledWith('sch1');
    });

    it('실행이 끝나면 게시를 시도한다 — 완료된 게시 대상이면', async () => {
        scheduleRepo.get.mockResolvedValue({ id: 'sch1', user_id: 'u1', goal: 'g', publish_slug: 'daily' });
        getAgentTask.mockResolvedValueOnce(scheduled).mockResolvedValue({ ...scheduled, status: 'completed', workspace_path: '/ws/t1' });
        await resumeParkedTask('t1');
        expect(execute).toHaveBeenCalledTimes(1);
        expect(publishScheduleOutput).toHaveBeenCalledWith('daily', '/ws/t1');
    });

    it('예약이 지워졌으면 예약 전용 입력 없이 종전처럼 돈다(실패시키지 않는다)', async () => {
        scheduleRepo.get.mockResolvedValue(undefined);
        getAgentTask.mockResolvedValue(scheduled);
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        expect(input().goal).toBe('g');
        expect(input()).not.toHaveProperty('totalTimeoutMs');
        expect(input()).not.toHaveProperty('onTerminal');
    });

    it('예약 id 가 없는 작업(사람이 만든 작업·트리거)은 예약을 조회하지 않고 입력이 종전과 같다', async () => {
        getAgentTask.mockResolvedValue({ ...parked, unattended_origin: 'trigger' });
        await resumeParkedTask('t1');
        expect(scheduleRepo.get).not.toHaveBeenCalled();
        expect(input().goal).toBe('g');
        expect(Object.keys(input()).sort()).toEqual(['approvalPolicy', 'deviceId', 'executor', 'files', 'folderRel', 'goal', 'images', 'maxTurns',
            'resume', 'taskId', 'thinkingLevel', 'unattendedOrigin', 'userId', 'userRole']);
    });
});
