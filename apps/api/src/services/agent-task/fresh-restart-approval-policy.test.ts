/**
 * 처음부터 다시 시작하는 복구가 저장된 승인 정책으로 돈다 — 운영 설치본의 기본값(TASK_SANDBOX_APPROVAL_POLICY)을 모른다고 보고
 * 양방향을 본다. 실제 하한 함수(조직 없음 = 하한 없음)·실제 정책 결정(effectiveApprovalPolicy → resolveExecutorPlan)을 지난다.
 *  - 대기열 증발분·첫 체크포인트 전 중단(부팅 복구): 저장값 none + 설치본 기본값 all → none(종전 all), 저장값 all + 기본값 none →
 *    all(종전 none — 느슨해졌다). 저장값이 없으면 종전대로 기본값.
 *  - 로컬 실행기(주차 재개의 기기 대기 — hitl-park 가 저장값을 넘기는 것은 hitl-park-approval-floor 시험이 본다): 저장값 none →
 *    none(종전 로컬 기본값 all).
 */
const interrupted: unknown[] = [];
jest.mock('../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ updateAgentTask: jest.fn(async () => undefined), getLatestAgentTaskStep: jest.fn(async () => null), getUserById: jest.fn(async () => ({ role: 'user' })) }),
    getPool: () => ({}),
}));
jest.mock('../../data/repositories/agent-task-repository', () => ({
    AgentTaskRepository: jest.fn().mockImplementation(() => ({ getInterruptedAgentTasks: async () => interrupted, claimAgentTaskForRecovery: jest.fn(async () => true) })),
}));
jest.mock('../../data/repositories/agent-task-lease-repository', () => ({
    AgentTaskLeaseRepository: jest.fn().mockImplementation(() => ({ listExpiredLeaseTasks: async () => [], takeOverExpiredLease: jest.fn(async () => true) })),
}));
jest.mock('../../data/repositories/agent-task-run-repository', () => ({
    ...jest.requireActual('../../data/repositories/agent-task-run-repository'),
    AgentTaskRunRepository: jest.fn().mockImplementation(() => ({
        countRecoveriesWithoutProgress: jest.fn(async () => 0), failRecoveryLimit: jest.fn(async () => true), hasExecutionTrace: jest.fn(async () => false),
    })),
}));
jest.mock('../../config/runtime-limits', () => ({
    ...jest.requireActual('../../config/runtime-limits'),
    AGENT_TASK_LIMITS: { BOOT_RECOVERY_ENABLED: true, BOOT_RECOVERY_WINDOW_MS: 60_000, LEASE_ENABLED: true, LEASE_MS: 60_000, RECOVERY_MAX_ATTEMPTS: 3 },
}));
jest.mock('../../config/local-bridge', () => ({ LOCAL_BRIDGE: { ENABLED: true, DEVICE_WAIT_ENABLED: true } }));
jest.mock('../../data/repositories/agent-task-park-repository', () => ({ AgentTaskParkRepository: jest.fn().mockImplementation(() => ({ parkForDeviceRecovery: jest.fn(async () => true) })) }));
jest.mock('./hitl-park', () => ({ resumeParkedTask: jest.fn(async () => false) }));
const execute = jest.fn(async (_input: Record<string, unknown>) => undefined);
jest.mock('../AgentTaskService', () => ({
    AgentTaskService: Object.assign(jest.fn().mockImplementation(() => ({ execute })), { isRunning: () => false }),
}));
jest.mock('./task-queue', () => ({
    dispatchAgentTask: async (entry: { run: () => Promise<void> }) => { await entry.run(); return 'started'; },
    getAgentTaskQueue: () => ({ has: () => false }),
}));
jest.mock('../../monitoring/agent-task-alerts', () => ({ ...jest.requireActual('../../monitoring/agent-task-alerts'), sendAgentTaskAlert: jest.fn(async () => undefined) }));
// 조직 없음 — 실제 withOrgApprovalFloor 가 요청 값을 그대로 돌려준다(운영 조직 정책 0건과 같다)
jest.mock('../org/effective-policy', () => ({ ...jest.requireActual('../org/effective-policy'), resolveEffectivePolicy: jest.fn(async () => ({})) }));

import { recoverInterruptedAgentTasks } from './boot-recovery';
import { effectiveApprovalPolicy, storedApprovalPolicy } from './approval-policy-restore';
import { resolveExecutorPlan } from './executor-select';
import type { AgentTaskRunInput } from './types';

const savedSandboxPolicy = process.env.TASK_SANDBOX_APPROVAL_POLICY;
afterAll(() => {
    if (savedSandboxPolicy === undefined) delete process.env.TASK_SANDBOX_APPROVAL_POLICY; else process.env.TASK_SANDBOX_APPROVAL_POLICY = savedSandboxPolicy;
});
beforeEach(() => {
    interrupted.length = 0;
    jest.clearAllMocks();
});

/** 실행 루프와 같은 순서 — 실행 입력의 정책(재개면 저장값) → 실행기 계획의 정책 */
function runtimePolicy(input: Record<string, unknown>, stored: unknown): string {
    const run = input as unknown as AgentTaskRunInput;
    const approvalPolicy = effectiveApprovalPolicy(run, stored as string | null);
    return resolveExecutorPlan({ ...run, approvalPolicy, internalOnly: false }, 't1', 'u1').sandboxCfg.approvalPolicy;
}

const base = { id: 't1', user_id: 'u1', goal: '목표', max_turns: 10, executor: 'sandbox', input_files: null, input_images: null, checkpoint: null };

describe('부팅 복구 — 처음부터 다시 디스패치해도 저장된 정책으로 돈다(설치본 기본값 양방향)', () => {
    it.each([
        // [상황, 행 상태, 저장값, 설치본 기본값, 실제로 도는 정책]
        ['대기열 증발분 · none 으로 시작 · 기본값 all', 'queued', 'none', 'all', 'none'],
        ['대기열 증발분 · all 로 시작 · 기본값 none(종전엔 느슨해졌다)', 'queued', 'all', 'none', 'all'],
        ['대기열 증발분 · high-risk · 기본값 all', 'queued', 'high-risk', 'all', 'high-risk'],
        ['첫 체크포인트 전 중단 · none · 기본값 all', 'running', 'none', 'all', 'none'],
        ['첫 체크포인트 전 중단 · all · 기본값 none', 'running', 'all', 'none', 'all'],
        ['저장값 없음 · 기본값 none — 종전과 같다', 'queued', null, 'none', 'none'],
        ['저장값 없음 · 기본값 all — 종전과 같다', 'queued', null, 'all', 'all'],
    ])('%s', async (_name, status, stored, sandboxDefault, expected) => {
        process.env.TASK_SANDBOX_APPROVAL_POLICY = sandboxDefault as string;
        interrupted.push({ ...base, status, approval_policy: stored });
        await expect(recoverInterruptedAgentTasks()).resolves.toMatchObject({ resumed: 1 });
        const input = execute.mock.calls[0][0];
        expect(input.resume).toBeUndefined(); // 처음부터 다시 시작
        expect(runtimePolicy(input, stored)).toBe(expected);
    });
});

describe('로컬 실행기 — 처음부터 다시 시작(기기 대기)에 저장값이 실리면 로컬 기본값 all 이 아니라 저장값으로 돈다', () => {
    it.each([
        ['none 으로 시작', 'none', 'none'],
        ['high-risk 로 시작', 'high-risk', 'high-risk'],
        ['저장값 없음 — 종전처럼 로컬 기본값', null, 'all'],
    ])('%s', (_name, stored, expected) => {
        process.env.TASK_SANDBOX_APPROVAL_POLICY = 'none';
        // hitl-park 가 처음부터 다시 시작할 때 넘기는 입력 모양(하한 없음 = 저장값 그대로) — 저장값 전달은 hitl-park-approval-floor 시험
        const input = { taskId: 't1', goal: 'g', userId: 'u1', executor: 'local', deviceId: 'd1', approvalPolicy: storedApprovalPolicy(stored) };
        expect(runtimePolicy(input, stored)).toBe(expected);
    });
});
