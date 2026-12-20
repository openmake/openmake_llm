/**
 * 실행 밖 종료(out-of-run-terminal) — 실행 루프 밖에서 종료 상태를 쓴 예약 작업도 실행 안 종료와 같은 결과 반영·알림을 받는다.
 * 결과 반영(schedule-outcome)·예약 전용 입력(schedule-run-inputs)·종료 알림(terminal-notify)은 실제 함수를 쓰고 저장소·푸시만 대역이다.
 *  ① 쓰기가 실제로 종료를 썼을 때만 한 번 — 0행이면 반영하지 않고, 쓰기의 예외는 호출부로
 *  ② 예약이 아닌 작업·지워진 예약·결과 반영 꺼짐·이미 다시 실행됨 — 아무것도 하지 않는다(표식이 남아 주기 점검이 종전대로 알린다)
 *  ③ 모델 대기 만료 — 누적 토큰이 0 이어도 재실행 없이 실패로 센다. 실행 밖 종료 코드는 어느 것도 모델 미도달 재실행에 걸리지 않는다
 *  ④ 알림은 결과 반영의 판단대로 한 번 — 같은 서명이면 생략, 어느 쪽이든 표식을 지워 주기 점검이 다시 보내지 않는다
 *  ⑤ 중단 분류(복구 상한 등)는 세지 않는다 · 늦게 끝난 앞 회차는 예약에 쓰지 않는다 · 반영 실패는 본 처리를 막지 않는다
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
const clearTerminalNotifyPending = jest.fn(async (_id: string) => undefined);
jest.mock('../../../data/repositories/agent-task-repository', () => ({ AgentTaskRepository: jest.fn(() => ({ clearTerminalNotifyPending })) }));
const sendPush = jest.fn(async (_u: string, _p: unknown) => undefined);
jest.mock('../../PushService', () => ({ getPushService: () => ({ sendPush: (u: string, p: unknown) => sendPush(u, p) }) }));
const emitAgentTaskProgress = jest.fn();
jest.mock('../../../utils/event-bus', () => ({ emitAgentTaskProgress: (e: unknown) => emitAgentTaskProgress(e) }));

import { endTaskOutOfRun } from '../out-of-run-terminal';
import { failureSignature } from '../schedule-outcome';
import { AGENT_TASK_SCHEDULE, SCHEDULE_UNREACHABLE_ERROR_RE } from '../../../config/agent-task-schedule';
import { classifyAgentTaskFailure } from '../../../config/agent-task-failure-class';
import { getScheduleDisabledPush } from '../../../prompts/agent-task-schedule';
import type { AgentTaskSchedule } from '../../../data/repositories/agent-task-schedule-repository';

const schedule = (over: Partial<AgentTaskSchedule> = {}): AgentTaskSchedule => ({
    id: 's1', user_id: 'u1', goal: '오늘의 예약 목표', max_turns: 8, enabled: true, next_run_at: '2026-12-21T02:00:00.000Z',
    consecutive_failures: 1, last_failure_signature: null, retry_attempt: 0, created_at: '', updated_at: '', ...over,
});
const row = (over: Record<string, unknown> = {}) => ({
    id: 't1', user_id: 'u1', goal: '행의 목표', status: 'failed', error: 'model_wait_expired', result: null,
    total_tokens: 0, progress: 40, current_turn: 3, schedule_id: 's1', ...over,
});
/** notifyTaskTerminal 은 fire-and-forget — 푸시·표식 정리가 끝날 때까지 돌린다 */
const settle = () => new Promise((r) => setImmediate(r));
const genericPush = (status = '실패') => expect.objectContaining({ title: 'OpenMake 에이전트 작업', body: expect.stringContaining(`작업이 ${status}되었습니다`) });

/** 실행 밖 종료 코드 — model-wait·hitl-park·device-wait·browser-takeover·boot-recovery·agent-task-run-repository·task-lease 가 쓰는 값 */
const OUT_OF_RUN_ERRORS = [
    'model_wait_expired', 'hitl_park_expired', 'device_wait_expired', 'browser_takeover_expired',
    'interrupted', 'interrupted_local_device', 'recovery_limit', 'lease_held_elsewhere',
];

beforeEach(() => {
    jest.clearAllMocks();
    repo.get.mockResolvedValue(schedule());
    repo.isSupersededRun.mockResolvedValue(false);
    getAgentTask.mockResolvedValue(row());
});

describe('endTaskOutOfRun — ① 쓰기가 종료를 썼을 때만', () => {
    it('0행(그 사이 재개·다른 경로)이면 행을 읽지도 않고 false 를 돌려준다', async () => {
        await expect(endTaskOutOfRun('t1', async () => false)).resolves.toBe(false);
        await settle();
        expect(getAgentTask).not.toHaveBeenCalled();
        expect(repo.recordRunFailure).not.toHaveBeenCalled();
        expect(sendPush).not.toHaveBeenCalled();
    });

    it('쓰기의 예외는 종전대로 호출부로 — 반영은 하지 않는다', async () => {
        await expect(endTaskOutOfRun('t1', async () => { throw new Error('db down'); })).rejects.toThrow('db down');
        expect(getAgentTask).not.toHaveBeenCalled();
    });

    it('종료를 썼으면 쓴 뒤의 행으로 한 번 반영하고 true 를 돌려준다', async () => {
        await expect(endTaskOutOfRun('t1', async () => true)).resolves.toBe(true);
        await settle();
        expect(getAgentTask).toHaveBeenCalledTimes(1);
        expect(getAgentTask).toHaveBeenCalledWith('t1');
        expect(repo.isSupersededRun).toHaveBeenCalledWith('s1', 't1'); // 같은 함수 — 최신 회차 판정 포함(applyScheduleRunOutcome)
        expect(repo.recordRunFailure).toHaveBeenCalledTimes(1);
    });
});

describe('endTaskOutOfRun — ② 반영하지 않는 경우(종전 그대로)', () => {
    it('예약이 아닌 작업(예약 id 없음) — 예약을 조회하지 않고 알림도 표식도 건드리지 않는다(주기 점검이 종전대로 알린다)', async () => {
        getAgentTask.mockResolvedValue(row({ schedule_id: null }));
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        expect(ScheduleRepoCtor).not.toHaveBeenCalled();
        expect(repo.get).not.toHaveBeenCalled();
        expect(sendPush).not.toHaveBeenCalled();
        expect(emitAgentTaskProgress).not.toHaveBeenCalled();
        expect(clearTerminalNotifyPending).not.toHaveBeenCalled();
    });

    it('예약이 지워졌으면 반영 없이 종전대로(표식을 남긴다)', async () => {
        repo.get.mockResolvedValue(undefined);
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        expect(repo.recordRunFailure).not.toHaveBeenCalled();
        expect(sendPush).not.toHaveBeenCalled();
        expect(clearTerminalNotifyPending).not.toHaveBeenCalled();
    });

    it('예약 조회가 실패해도 반영 없이 종전대로 — 본 처리는 성공으로 돌려준다', async () => {
        repo.get.mockRejectedValue(new Error('db down'));
        await expect(endTaskOutOfRun('t1', async () => true)).resolves.toBe(true);
        await settle();
        expect(sendPush).not.toHaveBeenCalled();
        expect(clearTerminalNotifyPending).not.toHaveBeenCalled();
    });

    it('결과 반영을 끈 설정이면 반영 없이 종전대로(실행 안 종료에도 onTerminal 이 없다)', async () => {
        const restore = jest.replaceProperty(AGENT_TASK_SCHEDULE, 'RUN_OUTCOME_ENABLED', false);
        try {
            await endTaskOutOfRun('t1', async () => true);
            await settle();
            expect(repo.recordRunFailure).not.toHaveBeenCalled();
            expect(sendPush).not.toHaveBeenCalled();
            expect(clearTerminalNotifyPending).not.toHaveBeenCalled();
        } finally { restore.restore(); }
    });

    it('읽은 행이 이미 종료 상태가 아니면(곧바로 다시 실행됨) 그 실행이 맡는다 — 반영하지 않는다', async () => {
        getAgentTask.mockResolvedValue(row({ status: 'queued' }));
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        expect(repo.get).not.toHaveBeenCalled();
        expect(sendPush).not.toHaveBeenCalled();
    });

    it('행 조회가 실패해도 던지지 않는다 — 본 처리는 성공, 표식이 남아 주기 점검이 알린다', async () => {
        getAgentTask.mockRejectedValue(new Error('db down'));
        await expect(endTaskOutOfRun('t1', async () => true)).resolves.toBe(true);
        await settle();
        expect(clearTerminalNotifyPending).not.toHaveBeenCalled();
    });
});

describe('endTaskOutOfRun — ③ 모델 대기 만료는 재실행 없이 실패로 센다', () => {
    it('누적 토큰 0 이어도 재실행을 걸지 않고 연속 실패에 더한다(오류 코드가 모델 미도달 문구가 아니다)', async () => {
        getAgentTask.mockResolvedValue(row({ error: 'model_wait_expired', total_tokens: 0 }));
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        expect(repo.scheduleRetry).not.toHaveBeenCalled();
        expect(repo.recordRunFailure).toHaveBeenCalledWith('s1', { failures: 2, signature: failureSignature('model_wait_expired'), disable: false, reason: null });
        expect(failureSignature('model_wait_expired').startsWith('llm_error:')).toBe(true);
    });

    it.each(OUT_OF_RUN_ERRORS)('%s — 아는 코드이고(분류표에 있음) 모델 미도달 재실행 문구에 걸리지 않는다', (code) => {
        expect(classifyAgentTaskFailure(code)).not.toBe('unknown');
        expect(SCHEDULE_UNREACHABLE_ERROR_RE.test(code)).toBe(false);
    });

    it('질문·승인 주차 만료도 실패(timeout)로 센다', async () => {
        getAgentTask.mockResolvedValue(row({ error: 'hitl_park_expired', total_tokens: 1200 }));
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        expect(repo.recordRunFailure).toHaveBeenCalledWith('s1', expect.objectContaining({ signature: failureSignature('hitl_park_expired'), failures: 2 }));
        expect(failureSignature('hitl_park_expired').startsWith('timeout:')).toBe(true);
    });
});

describe('endTaskOutOfRun — ④ 알림은 결과 반영의 판단대로 한 번', () => {
    it('새 실패면 종료 알림을 한 번 보내고(화면 이벤트 포함) 표식을 지운다 — 주기 점검이 다시 보내지 않는다', async () => {
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        expect(sendPush).toHaveBeenCalledTimes(1);
        expect(sendPush).toHaveBeenCalledWith('u1', genericPush());
        expect(emitAgentTaskProgress).toHaveBeenCalledWith({ userId: 'u1', taskId: 't1', status: 'failed', progress: 40, currentTurn: 3 });
        expect(clearTerminalNotifyPending).toHaveBeenCalledWith('t1');
    });

    it('지난번과 같은 실패 서명이면 알림을 생략하고 표식만 지운다(같은 실패 서명 억제 규칙 그대로)', async () => {
        repo.get.mockResolvedValue(schedule({ last_failure_signature: failureSignature('model_wait_expired') }));
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        expect(repo.recordRunFailure).toHaveBeenCalledTimes(1);
        expect(sendPush).not.toHaveBeenCalled();
        expect(clearTerminalNotifyPending).toHaveBeenCalledWith('t1');
    });

    it('연속 실패 상한이면 예약을 끄고 꺼짐 알림을 보낸다 — 실행 안 종료와 같다', async () => {
        repo.get.mockResolvedValue(schedule({ consecutive_failures: AGENT_TASK_SCHEDULE.RUN_FAILURE_DISABLE_AFTER - 1, last_failure_signature: failureSignature('model_wait_expired') }));
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        expect(repo.recordRunFailure).toHaveBeenCalledWith('s1', expect.objectContaining({ failures: AGENT_TASK_SCHEDULE.RUN_FAILURE_DISABLE_AFTER, disable: true, reason: expect.any(String) }));
        expect(sendPush).toHaveBeenCalledTimes(1); // 같은 서명이라 종료 알림은 생략, 꺼짐 알림만
        expect(sendPush).toHaveBeenCalledWith('u1', getScheduleDisabledPush('오늘의 예약 목표', AGENT_TASK_SCHEDULE.RUN_FAILURE_DISABLE_AFTER));
    });

    it('결과 반영 저장이 실패하면 알리는 쪽 — 본 처리는 성공', async () => {
        repo.recordRunFailure.mockRejectedValueOnce(new Error('db down'));
        await expect(endTaskOutOfRun('t1', async () => true)).resolves.toBe(true);
        await settle();
        expect(sendPush).toHaveBeenCalledWith('u1', genericPush());
    });
});

describe('endTaskOutOfRun — ⑤ 결과 반영의 다른 규칙도 그대로', () => {
    it.each(['recovery_limit', 'interrupted', 'interrupted_local_device', 'lease_held_elsewhere'])('%s(중단 분류) — 예약의 실패로 세지 않고 알린다', async (error) => {
        getAgentTask.mockResolvedValue(row({ error, total_tokens: 500 }));
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        expect(repo.recordRunFailure).not.toHaveBeenCalled();
        expect(repo.recordRunSuccess).not.toHaveBeenCalled();
        expect(repo.scheduleRetry).not.toHaveBeenCalled();
        expect(sendPush).toHaveBeenCalledWith('u1', genericPush());
        expect(clearTerminalNotifyPending).toHaveBeenCalledWith('t1');
    });

    it('늦게 끝난 앞 회차(그 뒤 다른 발화가 작업을 만듦)는 예약에 쓰지 않고 이 실행 결과로만 알린다', async () => {
        repo.isSupersededRun.mockResolvedValue(true);
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        expect(repo.get).toHaveBeenCalledTimes(1); // 예약 전용 입력을 만들 때 한 번 — 반영은 예약을 읽지 않는다
        expect(repo.recordRunFailure).not.toHaveBeenCalled();
        expect(repo.scheduleRetry).not.toHaveBeenCalled();
        expect(sendPush).toHaveBeenCalledWith('u1', genericPush());
    });

    it('반영에 넘기는 값은 실행 안 종료와 같은 모양 — 상태·오류·결과·누적 토큰(행의 값)', async () => {
        getAgentTask.mockResolvedValue(row({ error: 'hitl_park_expired', result: '부분 결과', total_tokens: 3210 }));
        repo.get.mockResolvedValue(schedule({ last_failure_signature: failureSignature('hitl_park_expired') }));
        await endTaskOutOfRun('t1', async () => true);
        await settle();
        // 같은 서명 → 알림 생략: 오류 글이 그대로 넘어갔다. 누적 토큰이 있으면 재실행 대상도 아니다.
        expect(sendPush).not.toHaveBeenCalled();
        expect(repo.recordRunFailure).toHaveBeenCalledWith('s1', expect.objectContaining({ signature: failureSignature('hitl_park_expired') }));
    });
});
