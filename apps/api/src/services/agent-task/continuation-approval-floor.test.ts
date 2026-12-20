/**
 * 장기 실행 후속 세그먼트 디스패치도 조직 승인 하한(129)을 지난다 — 앞 세그먼트의 정책(후속 행에 복사됨)을 잇되 지금의 하한을 다시 건다.
 * 후속을 새로 만들 때(continueAsNewSegment)와 소유권 없는 후속을 다시 디스패치할 때(redispatchUnleasedSuccessor)가 같은
 * dispatchSuccessor 를 지난다 — 여기선 재디스패치로 확인한다. 하한 계산 자체는 __tests__/org-approval-floor.test.ts 가 본다.
 */
jest.mock('../../utils/logger', () => ({ createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }) }));
const dispatchMock = jest.fn(async (entry: { run: () => Promise<void> }) => { await entry.run(); return 'started'; });
jest.mock('./task-queue', () => ({ dispatchAgentTask: (...a: unknown[]) => dispatchMock(...(a as [never])) }));
jest.mock('../../data/repositories/agent-task-lease-repository', () => ({
    ...jest.requireActual('../../data/repositories/agent-task-lease-repository'),
    AgentTaskLeaseRepository: jest.fn(() => ({ claimUnleasedPendingForRedispatch: jest.fn().mockResolvedValue(true) })),
}));
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({}), getPool: () => ({}) }));
const executeMock = jest.fn(async (_input: Record<string, unknown>) => undefined);
jest.mock('../AgentTaskService', () => ({ AgentTaskService: jest.fn(() => ({ execute: (...a: unknown[]) => executeMock(...(a as [never])) })) }));
const withOrgApprovalFloor = jest.fn();
jest.mock('./org-approval-floor', () => ({ withOrgApprovalFloor: (...a: unknown[]) => withOrgApprovalFloor(...a) }));

import { redispatchUnleasedSuccessor } from './continuation';
import type { AgentTask } from '../../data/models/unified-database.types';
import type { ChatMessage } from '../../llm/types';

const successor = {
    id: 's1', user_id: 'u1', goal: '목표', max_turns: 10, executor: 'local', device_id: 'd1', folder_rel: 'repo',
    input_files: null, input_images: null, plan: null, approval_policy: 'none', thinking_level: null,
} as unknown as AgentTask;
const seeded: ChatMessage[] = [{ role: 'user', content: '목표' }];
const input = () => executeMock.mock.calls[0][0];

beforeEach(() => {
    jest.clearAllMocks();
    withOrgApprovalFloor.mockImplementation(async (_u: string, requested?: string) => requested);
});

describe('redispatchUnleasedSuccessor — 조직 승인 하한', () => {
    it('후속 행의 정책·실행기를 하한 함수에 넘기고 그 결과로 이어 간다', async () => {
        withOrgApprovalFloor.mockResolvedValue('high-risk');
        await expect(redispatchUnleasedSuccessor(successor, seeded, 'user', { staleMs: 1 })).resolves.toBe(true);
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', 'none', 'local');
        expect(input()).toMatchObject({ taskId: 's1', approvalPolicy: 'high-risk', executor: 'local', resume: expect.objectContaining({ conversation: seeded }) });
    });

    it('하한이 없으면 후속 행의 정책 그대로', async () => {
        await redispatchUnleasedSuccessor(successor, seeded, 'user', { staleMs: 1 });
        expect(input()).toMatchObject({ approvalPolicy: 'none' });
    });

    it('후속 행에 정책이 없으면 정하지 않은 값으로 부른다', async () => {
        await redispatchUnleasedSuccessor({ ...successor, approval_policy: null } as AgentTask, seeded, 'user', { staleMs: 1 });
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', undefined, 'local');
        expect(input().approvalPolicy).toBeUndefined();
    });
});
