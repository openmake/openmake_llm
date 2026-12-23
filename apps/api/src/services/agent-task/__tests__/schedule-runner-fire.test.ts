/**
 * 예약 발화 흐름 — 이전 실행이 돌고 있으면 건너뛰고, 같은 발화의 작업이 이미 있으면 다시 만들지 않는다.
 */
const repo = {
    getDue: jest.fn(),
    getLastTaskState: jest.fn(),
    markSkipped: jest.fn(async () => undefined),
    markRun: jest.fn(async () => undefined),
    markFailure: jest.fn(async () => undefined),
    recordRun: jest.fn(async () => undefined),
};
jest.mock('../../../data/repositories/agent-task-schedule-repository', () => ({ AgentTaskScheduleRepository: jest.fn(() => repo) }));
const isAccountActive = jest.fn(async (_userId: string) => true);
jest.mock('../../../data/account-active', () => ({ isAccountActive: (userId: string) => isAccountActive(userId) }));
const createAgentTask = jest.fn();
const findAgentTaskByCreateKey = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({
    getPool: () => ({}),
    getUnifiedDatabase: () => ({ createAgentTask, findAgentTaskByCreateKey, getUserById: async () => ({ role: 'user' }) }),
}));
const dispatchAgentTask = jest.fn(async (_p: { taskId: string; run: () => Promise<void> }) => undefined);
jest.mock('../task-queue', () => ({ dispatchAgentTask: (p: { taskId: string; run: () => Promise<void> }) => dispatchAgentTask(p) }));
const execute = jest.fn(async (_input: Record<string, unknown>) => undefined);
jest.mock('../../AgentTaskService', () => ({ AgentTaskService: jest.fn(() => ({ execute })) }));
jest.mock('../../PushService', () => ({ getPushService: () => ({ sendPush: async () => undefined }) }));
jest.mock('../schedule-publish', () => ({ publishScheduleOutput: async () => undefined }));
const resolveEffectivePolicy = jest.fn(async (_userId: string) => ({} as { approvalPolicyMin?: string }));
jest.mock('../../org/effective-policy', () => ({
    ...jest.requireActual('../../org/effective-policy'),
    resolveEffectivePolicy: (userId: string) => resolveEffectivePolicy(userId),
}));
jest.mock('../../../data/user-manager', () => ({ isAdminRole: () => false, getUserManager: () => ({ getUserById: async () => ({ role: 'user' }) }) }));

import { runScheduleTick } from '../schedule-runner';
import { buildScheduleRunInputs } from '../schedule-run-inputs';
import { scheduleFireKey } from '../schedule-fire';
import { beginAgentTaskShutdown, resetAgentTaskShutdownForTest } from '../shutdown-drain';
import { AGENT_TASK_SCHEDULE } from '../../../config/agent-task-schedule';

const NOW = Date.parse('2026-10-04T01:00:00Z');
const schedule = (over: Record<string, unknown> = {}) => ({
    id: 's1', user_id: 'u1', goal: '일일 보고', cron: null, interval_seconds: 600, max_turns: 8,
    next_run_at: '2026-10-04T01:00:00.000Z', enabled: true, last_task_id: 'prev', consecutive_failures: 0, ...over,
});

beforeEach(() => { jest.clearAllMocks(); createAgentTask.mockResolvedValue(true); });

describe('runScheduleTick — 발화', () => {
    it('계정 상태를 확인하지 못하면 실행하지 않고 실패로 남긴다 — 확인되지 않은 계정으로 돌지 않게', async () => {
        repo.getDue.mockResolvedValue([schedule()]);
        isAccountActive.mockRejectedValueOnce(new Error('db down'));
        await runScheduleTick(NOW);
        expect(createAgentTask).not.toHaveBeenCalled();
        expect(repo.markFailure).toHaveBeenCalledTimes(1);
    });

    it('이전 실행이 아직 돌고 있으면 작업을 만들지 않고 건너뛴 사실을 남긴다', async () => {
        repo.getDue.mockResolvedValue([schedule()]);
        repo.getLastTaskState.mockResolvedValue({ status: 'running', updatedAt: new Date(NOW - 60_000) });
        await runScheduleTick(NOW);
        expect(createAgentTask).not.toHaveBeenCalled();
        expect(dispatchAgentTask).not.toHaveBeenCalled();
        expect(repo.markSkipped).toHaveBeenCalledWith('s1', expect.any(Number));
        expect(repo.recordRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'skipped' }));
        expect(repo.markFailure).not.toHaveBeenCalled();
    });

    it('이전 실행이 끝났으면 발화 멱등 키와 함께 작업을 만들고 제출한다', async () => {
        const s = schedule();
        repo.getDue.mockResolvedValue([s]);
        repo.getLastTaskState.mockResolvedValue({ status: 'completed', updatedAt: new Date(NOW) });
        await runScheduleTick(NOW);
        // 무인 출처(233)·예약 id(235)를 행에 남긴다 — 주차했다 재개돼도 무인으로 판단하고, 다시 도는 실행이 이 예약을 찾아 예약 전용 입력을 되살린다
        expect(createAgentTask).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', idempotencyKey: scheduleFireKey('s1', s.next_run_at), unattendedOrigin: 'schedule', scheduleId: 's1' }));
        expect(dispatchAgentTask).toHaveBeenCalledTimes(1);
        expect(repo.markRun).toHaveBeenCalledWith('s1', expect.any(Number), dispatchAgentTask.mock.calls[0][0].taskId, false);
        expect(repo.recordRun).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'fired' }));
    });

    it('예약 실행은 무인 출처를 실행 입력으로 넘긴다 — 실행 서비스가 무인 표시를 켜 승인이 필요한 호출을 기다리지 않게', async () => {
        repo.getDue.mockResolvedValue([schedule()]);
        repo.getLastTaskState.mockResolvedValue(null);
        dispatchAgentTask.mockImplementationOnce(async (p) => { await p.run(); return undefined; });
        await runScheduleTick(NOW);
        expect(execute).toHaveBeenCalledWith(expect.objectContaining({ taskId: dispatchAgentTask.mock.calls[0][0].taskId, unattendedOrigin: 'schedule' }));
    });

    it('처음 실행도 예약 전용 입력을 공유 함수로 싣는다 — 예약 총 예산·안내 붙은 목표(다시 도는 실행과 같은 값)', async () => {
        const { AGENT_TASK_LIMITS } = jest.requireActual('../../../config/runtime-limits');
        repo.getDue.mockResolvedValue([schedule()]);
        repo.getLastTaskState.mockResolvedValue(null);
        dispatchAgentTask.mockImplementationOnce(async (p) => { await p.run(); return undefined; });
        await runScheduleTick(NOW);
        const taskId = dispatchAgentTask.mock.calls[0][0].taskId;
        const shared = buildScheduleRunInputs(repo as never, schedule() as never, { taskId, goal: '일일 보고' }).input;
        expect(execute.mock.calls[0][0]).toMatchObject({ goal: shared.goal, totalTimeoutMs: AGENT_TASK_LIMITS.SCHEDULE_TOTAL_TIMEOUT_MS });
    });

    it.each([true, false])('처음 실행은 모델 장애 때 주차하지 않고 실패한다고 싣는다(결과 반영 %s — 끈 설정에서도 종전 동작 그대로)', async (runOutcome) => {
        const cfg = AGENT_TASK_SCHEDULE as { RUN_OUTCOME_ENABLED: boolean };
        const before = cfg.RUN_OUTCOME_ENABLED;
        cfg.RUN_OUTCOME_ENABLED = runOutcome;
        try {
            repo.getDue.mockResolvedValue([schedule()]);
            repo.getLastTaskState.mockResolvedValue(null);
            dispatchAgentTask.mockImplementationOnce(async (p) => { await p.run(); return undefined; });
            await runScheduleTick(NOW);
            expect(execute).toHaveBeenCalledWith(expect.objectContaining({ unattendedOrigin: 'schedule', failOnModelOutage: true }));
            expect(typeof execute.mock.calls[0][0].onTerminal).toBe(runOutcome ? 'function' : 'undefined');
        } finally {
            cfg.RUN_OUTCOME_ENABLED = before;
        }
    });

    it('같은 발화의 작업이 이미 있으면(재시작 뒤) 다시 만들거나 제출하지 않고 발화 기록만 맞춘다', async () => {
        repo.getDue.mockResolvedValue([schedule({ last_task_id: null })]);
        repo.getLastTaskState.mockResolvedValue(null);
        createAgentTask.mockResolvedValue(false);
        findAgentTaskByCreateKey.mockResolvedValue({ id: 'existing-task' });
        await runScheduleTick(NOW);
        expect(dispatchAgentTask).not.toHaveBeenCalled();
        expect(repo.markRun).toHaveBeenCalledWith('s1', expect.any(Number), 'existing-task', false);
        expect(repo.markFailure).not.toHaveBeenCalled();
    });

    it('멈춘 채 남은 진행 중 표시(오래 갱신 없음)는 발화를 막지 않는다', async () => {
        repo.getDue.mockResolvedValue([schedule()]);
        repo.getLastTaskState.mockResolvedValue({ status: 'running', updatedAt: new Date(NOW - 3 * 60 * 60_000) });
        await runScheduleTick(NOW);
        expect(dispatchAgentTask).toHaveBeenCalledTimes(1);
    });
});

describe('runScheduleTick — 실행 결과 반영', () => {
    it('제출 성공만으로는 연속 실패를 풀지 않고, 작업에 종료 결과 통로를 넘긴다', async () => {
        repo.getDue.mockResolvedValue([schedule()]);
        repo.getLastTaskState.mockResolvedValue(null);
        const execute = jest.fn(async (_input: { onTerminal?: unknown }) => undefined);
        (jest.requireMock('../../AgentTaskService').AgentTaskService as jest.Mock).mockImplementation(() => ({ execute }));
        dispatchAgentTask.mockImplementationOnce(async (p: { taskId: string; run?: () => Promise<void> }) => { await p.run?.(); });
        await runScheduleTick(NOW);
        expect(repo.markRun).toHaveBeenCalledWith('s1', expect.any(Number), expect.any(String), false);
        expect(typeof execute.mock.calls[0][0].onTerminal).toBe('function');
    });
});

describe('runScheduleTick — 조직 승인 하한(S1)', () => {
    const runWith = async (min: string | undefined): Promise<string> => {
        resolveEffectivePolicy.mockResolvedValueOnce(min ? { approvalPolicyMin: min } : {});
        repo.getDue.mockResolvedValue([schedule()]);
        repo.getLastTaskState.mockResolvedValue(null);
        const execute = jest.fn(async (_input: { approvalPolicy?: string }) => undefined);
        (jest.requireMock('../../AgentTaskService').AgentTaskService as jest.Mock).mockImplementation(() => ({ execute }));
        dispatchAgentTask.mockImplementationOnce(async (p: { taskId: string; run?: () => Promise<void> }) => { await p.run?.(); });
        await runScheduleTick(NOW);
        expect(resolveEffectivePolicy).toHaveBeenCalledWith('u1');
        return execute.mock.calls[0][0].approvalPolicy as string;
    };

    it('조직이 하한을 두면 예약 정책보다 엄격한 쪽으로 실행한다', async () => {
        expect(await runWith('high-risk')).toBe('high-risk');
    });

    it('하한이 없으면 예약 정책 그대로', async () => {
        const { AGENT_TASK_LIMITS } = jest.requireActual('../../../config/runtime-limits');
        expect(await runWith(undefined)).toBe(AGENT_TASK_LIMITS.SCHEDULE_APPROVAL_POLICY);
    });
});

describe('runScheduleTick — 모델 미도달 재실행 발화', () => {
    it('정규 발화 시각은 그대로 두고, 정규 발화와 다른 멱등 키로 작업을 만든다', async () => {
        const s = schedule({ next_run_at: '2026-10-04T02:00:00.000Z', retry_at: '2026-10-04T00:59:00.000Z' });
        repo.getDue.mockResolvedValue([s]);
        repo.getLastTaskState.mockResolvedValue({ status: 'failed', updatedAt: new Date(NOW) });
        await runScheduleTick(NOW);
        const key = createAgentTask.mock.calls[0][0].idempotencyKey as string;
        expect(key).not.toBe(scheduleFireKey('s1', s.next_run_at));
        expect(key).toContain('retry');
        expect(repo.markRun).toHaveBeenCalledWith('s1', Date.parse(s.next_run_at as string), expect.any(String), false);
    });
});

describe('runScheduleTick — "보고할 것 없음" 안내', () => {
    const run = async (): Promise<string> => {
        repo.getDue.mockResolvedValue([schedule()]);
        repo.getLastTaskState.mockResolvedValue(null);
        const execute = jest.fn(async (_input: { goal: string }) => undefined);
        (jest.requireMock('../../AgentTaskService').AgentTaskService as jest.Mock).mockImplementation(() => ({ execute }));
        dispatchAgentTask.mockImplementationOnce(async (p: { taskId: string; run?: () => Promise<void> }) => { await p.run?.(); });
        await runScheduleTick(NOW);
        return execute.mock.calls[0][0].goal;
    };

    const cfg = jest.requireActual('../../../config/agent-task-schedule').AGENT_TASK_SCHEDULE;

    it('기본(켜짐)은 목표 뒤에 표식 안내를 붙인다', async () => {
        expect(cfg.SILENT_ENABLED).toBe(true);
        const goal = await run();
        expect(goal.startsWith('일일 보고')).toBe(true);
        expect(goal).toContain('[NOTHING_TO_REPORT]');
    });

    it('끄면 목표를 그대로 넘긴다', async () => {
        const restore = jest.replaceProperty(cfg, 'SILENT_ENABLED', false);
        try {
            expect(await run()).toBe('일일 보고');
        } finally { restore.restore(); }
    });
});

describe('runScheduleTick — 서버 종료 중', () => {
    afterEach(() => resetAgentTaskShutdownForTest());

    it('발화하지 않고 발화 시각도 넘기지 않는다 — 다음 부팅의 첫 tick 이 실행한다', async () => {
        repo.getDue.mockResolvedValue([schedule()]);
        beginAgentTaskShutdown();
        await expect(runScheduleTick(NOW)).resolves.toBe(0);
        expect(repo.getDue).not.toHaveBeenCalled();
        expect(createAgentTask).not.toHaveBeenCalled();
        expect(repo.markRun).not.toHaveBeenCalled();
        expect(repo.markSkipped).not.toHaveBeenCalled();
    });
});
