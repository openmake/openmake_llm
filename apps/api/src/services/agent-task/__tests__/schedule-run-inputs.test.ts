/**
 * 예약 전용 실행 입력(schedule-run-inputs) — 예약 실행기의 처음 실행과 다시 도는 실행이 같은 함수로 만든다.
 *  ① 처음 실행과 같은 값: 목표 뒤 "보고할 것 없음" 안내 · 예약 총 예산 · 종료 결과 반영 — 모델 장애 즉시 실패는 싣지 않는다(처음 실행만)
 *  ② 결과 반영을 끄면 안내·반영이 함께 빠지고, 안내만 끄면 목표 그대로
 *  ③ 다시 도는 실행: 행의 예약 id 로 예약을 찾는다 — 예약 id 가 없으면 조회하지 않고, 예약이 없거나 조회가 실패하면 입력 없이(실패시키지 않음)
 *  ④ 종료 결과 반영은 최신 회차일 때만 예약에 쓴다 — 그 뒤 다른 발화가 있었으면 쓰지 않고 알림만 이 실행의 결과로
 *  ⑤ 실행 뒤 게시: 완료·게시 대상·최신 회차일 때만
 */
const repo = {
    get: jest.fn(),
    isSupersededRun: jest.fn(async (_scheduleId: string, _taskId: string) => false),
    recordRunSuccess: jest.fn(async (_id: string) => undefined),
    recordRunFailure: jest.fn(async (_id: string, _p: unknown) => undefined),
    scheduleRetry: jest.fn(async (_id: string, _at: number, _attempt: number) => undefined),
};
const ScheduleRepoCtor = jest.fn(() => repo);
jest.mock('../../../data/repositories/agent-task-schedule-repository', () => ({ AgentTaskScheduleRepository: jest.fn(() => ScheduleRepoCtor()) }));
const getAgentTask = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}), getUnifiedDatabase: () => ({ getAgentTask }) }));
const publishScheduleOutput = jest.fn(async (_slug: string, _ws?: string): Promise<string | null> => 'https://example.com/r/latest.html');
jest.mock('../schedule-publish', () => ({ publishScheduleOutput: (slug: string, ws?: string) => publishScheduleOutput(slug, ws) }));
const sendPush = jest.fn(async (_u: string, _p: unknown) => undefined);
jest.mock('../../PushService', () => ({ getPushService: () => ({ sendPush: (u: string, p: unknown) => sendPush(u, p) }) }));

import { buildScheduleRunInputs, resolveScheduleRunInputs } from '../schedule-run-inputs';
import { AGENT_TASK_SCHEDULE } from '../../../config/agent-task-schedule';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import { getScheduleSilentNote, AGENT_TASK_SCHEDULE_SILENT_MARKER } from '../../../prompts/agent-task-schedule';
import type { AgentTaskSchedule } from '../../../data/repositories/agent-task-schedule-repository';

const schedule = (over: Partial<AgentTaskSchedule> = {}): AgentTaskSchedule => ({
    id: 's1', user_id: 'u1', goal: '오늘의 예약 목표', max_turns: 8, enabled: true, next_run_at: '2026-12-21T02:00:00.000Z',
    consecutive_failures: 1, last_failure_signature: null, retry_attempt: 0, created_at: '', updated_at: '', ...over,
});

beforeEach(() => {
    jest.clearAllMocks();
    repo.get.mockResolvedValue(schedule());
    repo.isSupersededRun.mockResolvedValue(false);
    getAgentTask.mockResolvedValue({ id: 't1', status: 'completed', workspace_path: '/ws/t1' });
});

describe('buildScheduleRunInputs — ① 처음 실행과 같은 예약 전용 입력', () => {
    it('목표 뒤 안내 · 예약 총 예산 · 종료 결과 반영을 싣고, 모델 장애 즉시 실패는 싣지 않는다', () => {
        const { input } = buildScheduleRunInputs(repo, schedule(), { taskId: 't1', goal: '행의 목표' });
        expect(input.goal).toBe('행의 목표' + getScheduleSilentNote());
        expect(input.totalTimeoutMs).toBe(AGENT_TASK_LIMITS.SCHEDULE_TOTAL_TIMEOUT_MS);
        expect(typeof input.onTerminal).toBe('function');
        expect(Object.keys(input).sort()).toEqual(['goal', 'onTerminal', 'totalTimeoutMs']);
    });

    it('목표는 예약의 지금 목표가 아니라 행의 목표다 — 발화 뒤 예약 목표가 바뀌어도 그 회차의 목표로 돈다', () => {
        const { input } = buildScheduleRunInputs(repo, schedule({ goal: '바뀐 목표' }), { taskId: 't1', goal: '발화 때 목표' });
        expect(input.goal.startsWith('발화 때 목표')).toBe(true);
        expect(input.goal).not.toContain('바뀐 목표');
    });
});

describe('buildScheduleRunInputs — ② 설정', () => {
    it('결과 반영을 끄면 안내도 반영도 없다(표식을 읽을 곳이 없다) — 예산은 그대로', () => {
        const restore = jest.replaceProperty(AGENT_TASK_SCHEDULE, 'RUN_OUTCOME_ENABLED', false);
        try {
            const { input } = buildScheduleRunInputs(repo, schedule(), { taskId: 't1', goal: 'g' });
            expect(input).toStrictEqual({ goal: 'g', totalTimeoutMs: AGENT_TASK_LIMITS.SCHEDULE_TOTAL_TIMEOUT_MS });
        } finally { restore.restore(); }
    });

    it('안내만 끄면 목표 그대로, 반영은 남는다', () => {
        const restore = jest.replaceProperty(AGENT_TASK_SCHEDULE, 'SILENT_ENABLED', false);
        try {
            const { input } = buildScheduleRunInputs(repo, schedule(), { taskId: 't1', goal: 'g' });
            expect(input.goal).toBe('g');
            expect(typeof input.onTerminal).toBe('function');
        } finally { restore.restore(); }
    });
});

describe('resolveScheduleRunInputs — ③ 다시 도는 실행', () => {
    it('예약 id 가 없으면(예약이 아닌 작업) 조회하지 않고 null — 종전 그대로', async () => {
        await expect(resolveScheduleRunInputs({ id: 't1', goal: 'g', schedule_id: null })).resolves.toBeNull();
        await expect(resolveScheduleRunInputs({ id: 't1', goal: 'g' })).resolves.toBeNull();
        expect(ScheduleRepoCtor).not.toHaveBeenCalled();
        expect(repo.get).not.toHaveBeenCalled();
    });

    it('행의 예약 id 로 예약을 찾아 처음 실행과 같은 입력을 만든다', async () => {
        const r = await resolveScheduleRunInputs({ id: 't1', goal: '행의 목표', schedule_id: 's1' });
        expect(repo.get).toHaveBeenCalledWith('s1');
        const first = buildScheduleRunInputs(repo, schedule(), { taskId: 't1', goal: '행의 목표' });
        expect(r?.input.goal).toBe(first.input.goal);
        expect(r?.input.totalTimeoutMs).toBe(first.input.totalTimeoutMs);
        expect(typeof r?.input.onTerminal).toBe('function');
    });

    it('꺼진 예약도 입력을 붙인다 — 처음 실행도 도중에 꺼져도 같은 입력으로 끝까지 돈다', async () => {
        repo.get.mockResolvedValue(schedule({ enabled: false }));
        await expect(resolveScheduleRunInputs({ id: 't1', goal: 'g', schedule_id: 's1' })).resolves.not.toBeNull();
    });

    it('예약이 지워졌으면 null — 입력 없이 종전처럼 돈다', async () => {
        repo.get.mockResolvedValue(undefined);
        await expect(resolveScheduleRunInputs({ id: 't1', goal: 'g', schedule_id: 'gone' })).resolves.toBeNull();
    });

    it('조회가 실패해도 던지지 않고 null', async () => {
        repo.get.mockRejectedValue(new Error('db down'));
        await expect(resolveScheduleRunInputs({ id: 't1', goal: 'g', schedule_id: 's1' })).resolves.toBeNull();
    });
});

describe('onTerminal — ④ 종료 결과 반영', () => {
    const onTerminal = () => buildScheduleRunInputs(repo, schedule(), { taskId: 't1', goal: 'g' }).input.onTerminal!;

    it('최신 회차면 예약에 반영한다 — 이 작업으로 최신 여부를 묻고, 성공이면 연속 실패를 푼다', async () => {
        await expect(onTerminal()({ status: 'completed' })).resolves.toBe(true);
        expect(repo.isSupersededRun).toHaveBeenCalledWith('s1', 't1');
        expect(repo.recordRunSuccess).toHaveBeenCalledWith('s1');
    });

    it('그 뒤 다른 발화가 있었으면 예약 상태를 쓰지 않는다 — 연속 실패·재실행은 새 회차가 맡는다', async () => {
        repo.isSupersededRun.mockResolvedValue(true);
        await expect(onTerminal()({ status: 'completed' })).resolves.toBe(true);
        await expect(onTerminal()({ status: 'failed', error: 'Connection error.', totalTokens: 0 })).resolves.toBe(true);
        await expect(onTerminal()({ status: 'failed', error: 'goal_incomplete', totalTokens: 9 })).resolves.toBe(true);
        expect(repo.get).not.toHaveBeenCalled();
        expect(repo.recordRunSuccess).not.toHaveBeenCalled();
        expect(repo.recordRunFailure).not.toHaveBeenCalled();
        expect(repo.scheduleRetry).not.toHaveBeenCalled();
    });

    it('앞 회차라도 표식뿐인 응답은 알리지 않는다', async () => {
        repo.isSupersededRun.mockResolvedValue(true);
        await expect(onTerminal()({ status: 'completed', result: AGENT_TASK_SCHEDULE_SILENT_MARKER })).resolves.toBe(false);
    });

    it('최신 여부 확인이 실패하면 종전대로 반영한다', async () => {
        repo.isSupersededRun.mockRejectedValue(new Error('db down'));
        await onTerminal()({ status: 'completed' });
        expect(repo.recordRunSuccess).toHaveBeenCalledWith('s1');
    });
});

describe('afterRun — ⑤ 완료 산출물 게시', () => {
    const afterRun = (over: Partial<AgentTaskSchedule> = { publish_slug: 'daily' }) => buildScheduleRunInputs(repo, schedule(over), { taskId: 't1', goal: 'g' }).afterRun();

    it('완료된 최신 회차는 게시하고 링크를 보낸다', async () => {
        await afterRun();
        expect(publishScheduleOutput).toHaveBeenCalledWith('daily', '/ws/t1');
        expect(sendPush).toHaveBeenCalledWith('u1', expect.objectContaining({ url: 'https://example.com/r/latest.html' }));
    });

    it('게시 대상이 아니면 작업을 읽지도 않는다', async () => {
        await afterRun({});
        expect(getAgentTask).not.toHaveBeenCalled();
        expect(publishScheduleOutput).not.toHaveBeenCalled();
    });

    it('완료가 아니면(주차·실패) 게시하지 않는다', async () => {
        getAgentTask.mockResolvedValue({ id: 't1', status: 'paused' });
        await afterRun();
        expect(publishScheduleOutput).not.toHaveBeenCalled();
    });

    it('그 뒤 다른 발화가 있었으면 게시하지 않는다 — 늦게 끝난 앞 회차가 새 회차의 리포트를 덮지 않게', async () => {
        repo.isSupersededRun.mockResolvedValue(true);
        await afterRun();
        expect(repo.isSupersededRun).toHaveBeenCalledWith('s1', 't1');
        expect(publishScheduleOutput).not.toHaveBeenCalled();
    });

    it('게시가 실패해도 던지지 않는다', async () => {
        publishScheduleOutput.mockRejectedValueOnce(new Error('disk'));
        await expect(afterRun()).resolves.toBeUndefined();
    });
});
