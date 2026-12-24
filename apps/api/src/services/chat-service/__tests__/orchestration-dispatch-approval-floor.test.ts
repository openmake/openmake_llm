/**
 * delegate_agent_task — 위임 작업도 조직 승인 하한(129)을 지난다(종전엔 서버 기본값으로만 돌아 하한보다 느슨할 수 있었다).
 * 위임은 정책을 받지 않으므로 정하지 않은 값으로 withOrgApprovalFloor 를 부르고(채팅 사용자 = 작업 소유자), 그 결과를 실행에 싣는다.
 * 하한 계산 자체는 services/agent-task/__tests__/org-approval-floor.test.ts 가 본다.
 */
const createAgentTask = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ createAgentTask, findAgentTaskByCreateKey: jest.fn() }),
}));
const execute = jest.fn();
jest.mock('../../AgentTaskService', () => ({
    AgentTaskService: jest.fn().mockImplementation(() => ({ execute })),
}));
jest.mock('../../agent-task/task-queue', () => ({
    dispatchAgentTask: jest.fn(async (entry: { run: () => Promise<unknown> }) => { await entry.run(); return 'started'; }),
}));
jest.mock('../../../data/message-images', () => ({ loadLatestUserMessageImages: jest.fn(async () => null) }));
jest.mock('../../agent-task/create-idempotency', () => ({
    claimDelegatedTaskDurable: jest.fn(async () => ({ priorTaskId: undefined, createKey: undefined })),
    releaseDelegatedTask: jest.fn(),
}));
const withOrgApprovalFloor = jest.fn();
jest.mock('../../agent-task/org-approval-floor', () => ({ withOrgApprovalFloor: (...a: unknown[]) => withOrgApprovalFloor(...a) }));

import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import { runOrchestrationTool } from '../orchestration-dispatch';

const userCtx = { userId: '3', role: 'user' } as never;

beforeEach(() => {
    jest.clearAllMocks();
    createAgentTask.mockResolvedValue(true);
    execute.mockResolvedValue(undefined);
});

describe('runOrchestrationTool(delegate_agent_task) — 조직 승인 하한', () => {
    it('정하지 않은 값으로 하한 함수를 부르고(작업 소유자 = 채팅 사용자) 그 결과로 실행한다', async () => {
        withOrgApprovalFloor.mockResolvedValue('high-risk');
        const out = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: '보고서' }, userCtx });
        expect(JSON.parse(out).status).toBe('started');
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('3', undefined);
        expect(execute).toHaveBeenCalledWith(expect.objectContaining({ userId: '3', goal: '보고서', approvalPolicy: 'high-risk' }));
    });

    it('하한이 없으면 종전처럼 정책 없이(실행기 기본값) 실행한다', async () => {
        withOrgApprovalFloor.mockResolvedValue(undefined);
        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: '보고서' }, userCtx });
        expect(execute.mock.calls[0][0].approvalPolicy).toBeUndefined();
    });

    it('도구 실행에 승인이 필요한 작업인지 결과에 싣는다 — 실제로 쓸 정책 기준', async () => {
        const run = async (goal: string) => JSON.parse(await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal }, userCtx })) as { needs_approval: boolean };
        withOrgApprovalFloor.mockResolvedValue(undefined);
        expect((await run('승인 1')).needs_approval).toBe(getTaskSandboxConfig().approvalPolicy !== 'none');
        withOrgApprovalFloor.mockResolvedValue('high-risk');
        expect((await run('승인 2')).needs_approval).toBe(true);
        withOrgApprovalFloor.mockResolvedValue('none');
        expect((await run('승인 3')).needs_approval).toBe(false);
    });

    it('게스트는 하한을 묻기 전에 거절한다', async () => {
        const out = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: '보고서' }, userCtx: { userId: 'guest', role: 'guest' } as never });
        expect(out).toMatch(/^Error:/);
        expect(withOrgApprovalFloor).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });
});
