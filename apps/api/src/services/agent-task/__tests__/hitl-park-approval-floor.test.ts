/**
 * 주차 재개(승인 답·기기 대기·모델 대기)도 조직 승인 하한(129)을 지난다.
 *  - 체크포인트에서 이어 가면 저장된 정책에 하한을 건다(하한이 없으면 저장값 그대로 — 서비스가 되살리던 값과 같다).
 *  - 체크포인트 없이 처음부터 다시 시작하면(기기·모델 대기) 종전처럼 정하지 않은 값에 하한을 건다 — 종전엔 하한도 저장값도 없이
 *    실행기 기본값으로 돌아, 시작 때 하한을 지났어도 다시 시작하면 하한보다 느슨해질 수 있었다.
 * 하한 계산 자체는 org-approval-floor.test.ts 가 본다.
 */
const getAgentTask = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getAgentTask, getAgentTaskSteps: jest.fn(async () => []), updateAgentTask: jest.fn() }), getPool: () => ({}) }));
jest.mock('../../../data/repositories/agent-task-repository', () => ({ AgentTaskRepository: jest.fn().mockImplementation(() => ({ claimParkedTask: jest.fn(async () => true) })) }));
const execute = jest.fn(async (_input: Record<string, unknown>) => undefined);
jest.mock('../../AgentTaskService', () => ({ AgentTaskService: jest.fn().mockImplementation(() => ({ execute })) }));
jest.mock('../task-queue', () => ({
    dispatchAgentTask: async (e: { run: () => Promise<void> }) => { await e.run(); return 'started'; },
    getAgentTaskQueue: () => ({ has: () => false, retryAfterRelease: jest.fn() }),
}));
jest.mock('../../task-sandbox/approval-gate', () => ({ getApprovalRegistry: () => ({ isClosing: () => false }) }));
jest.mock('../boot-recovery', () => ({ resolveUserRole: async () => 'user' }));
jest.mock('../../../config/local-bridge', () => ({ LOCAL_BRIDGE: { ENABLED: true, DEVICE_WAIT_ENABLED: true, DEVICE_WAIT_MAX_MS: 60_000, TAKEOVER_WAIT_MAX_MS: 30_000 } }));
jest.mock('../../local-bridge/registry', () => ({ getLocalBridgeRegistry: () => ({ getDevice: () => ({ deviceId: 'd1' }) }) }));
jest.mock('../../../data/repositories/agent-task-park-repository', () => ({ AgentTaskParkRepository: jest.fn().mockImplementation(() => ({ getParkReason: async () => null })) }));
const withOrgApprovalFloor = jest.fn();
jest.mock('../org-approval-floor', () => ({ withOrgApprovalFloor: (...a: unknown[]) => withOrgApprovalFloor(...a) }));

import { resumeParkedTask } from '../hitl-park';

const parked = {
    id: 't1', user_id: 'u1', goal: 'g', status: 'paused', max_turns: 10, priority: 0, executor: 'sandbox', approval_policy: 'none',
    checkpoint: { conversation: [{ role: 'user', content: 'g' }], completedTurn: 3 }, plan: null, input_files: null, input_images: null,
};
const input = () => execute.mock.calls[0][0];

beforeEach(() => {
    jest.clearAllMocks();
    withOrgApprovalFloor.mockImplementation(async (_u: string, requested?: string) => requested);
});

describe('resumeParkedTask — 조직 승인 하한', () => {
    it('이어 가면 저장된 정책·실행기를 하한 함수에 넘기고 그 결과로 재개한다', async () => {
        getAgentTask.mockResolvedValue(parked);
        withOrgApprovalFloor.mockResolvedValue('high-risk');
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', 'none', 'sandbox');
        expect(input()).toMatchObject({ approvalPolicy: 'high-risk', resume: expect.objectContaining({ fromTurn: 4 }) });
    });

    it('하한이 없으면 저장값 그대로 이어 간다', async () => {
        getAgentTask.mockResolvedValue(parked);
        await resumeParkedTask('t1');
        expect(input()).toMatchObject({ approvalPolicy: 'none' });
    });

    it('체크포인트 없이 처음부터 다시 시작하면(기기 대기) 정하지 않은 값으로 하한 함수를 부른다', async () => {
        getAgentTask.mockResolvedValue({ ...parked, executor: 'local', checkpoint: null });
        withOrgApprovalFloor.mockResolvedValue('all');
        await expect(resumeParkedTask('t1')).resolves.toBe(true);
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', undefined, 'local');
        expect(input()).toMatchObject({ approvalPolicy: 'all', executor: 'local' });
        expect(input().resume).toBeUndefined();
    });

    it('처음부터 다시 시작하고 하한이 없으면 종전처럼 정책 없이(실행기 기본값)', async () => {
        getAgentTask.mockResolvedValue({ ...parked, executor: 'local', checkpoint: null });
        await resumeParkedTask('t1');
        expect(input().approvalPolicy).toBeUndefined();
    });
});
