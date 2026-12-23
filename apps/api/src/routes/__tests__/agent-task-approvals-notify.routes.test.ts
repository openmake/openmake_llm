/**
 * 승인 이관·에스컬레이션·철회가 받는 사용자에게 agent_task_progress 변경 알림을 보내는지(HITL 2단계 D7).
 * asyncHandler 는 promise 를 기다리지 않아 setImmediate 로 흘려보낸다.
 */
const pending = { approvalId: 'apv1', taskId: 't1', userId: 'owner', toolName: 'write_file', args: {} };
const registry = {
    get: jest.fn(async () => pending),
    reassign: jest.fn(async () => true),
    find: jest.fn(async (): Promise<Record<string, unknown> | undefined> => pending),
    revoke: jest.fn(async () => 'revoked'),
};
jest.mock('../../services/task-sandbox/approval-gate', () => ({ getApprovalRegistry: () => registry }));
const notify = jest.fn(async (_p: unknown) => undefined);
jest.mock('../../services/agent-task/approval-change-notify', () => ({ notifyApprovalChange: (p: unknown) => notify(p) }));
jest.mock('../../services/agent-task/hitl-park', () => ({ resumeParkedTask: jest.fn() }));
jest.mock('../../services/PushService', () => ({ getPushService: () => ({ sendPush: async () => undefined }) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../services/org/membership-cache', () => ({ membershipsFor: async () => [{ orgId: 'org1' }] }));
jest.mock('../../data/repositories/organization-repository', () => ({
    OrganizationRepository: jest.fn().mockImplementation(() => ({ listMembers: async () => [{ user_id: 'boss', role: 'owner' }] })),
}));

import { approvalsRouter as router } from '../agent-task-approvals.routes';

function handler(path: string) {
    const layer = (router as any).stack.find((l: any) => l.route?.path === path);
    const stack = layer.route.stack;
    const h = stack[stack.length - 1].handle as (req: any, res: any, next: any) => void;
    return async (req: any, res: any, next: any) => { h(req, res, next); for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
}
function mockRes() {
    const res: any = { statusCode: 200 };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    return res;
}

beforeEach(() => jest.clearAllMocks());

describe('승인 변경 알림', () => {
    it('이관은 새 담당자에게 assigned 로 알린다', async () => {
        const res = mockRes();
        await handler('/approvals/:approvalId/reassign')({ params: { approvalId: 'apv1' }, body: { toUserId: 'peer' }, user: { id: 'admin1', role: 'admin' } }, res, jest.fn());
        expect(res.statusCode).toBe(200);
        expect(notify).toHaveBeenCalledWith({ userId: 'peer', taskId: 't1', approvalId: 'apv1', reason: 'assigned' });
    });

    it('에스컬레이션은 조직 관리자에게 escalated 로 알린다', async () => {
        const res = mockRes();
        await handler('/approvals/:approvalId/escalate')({ params: { approvalId: 'apv1' }, body: {}, user: { id: 'owner', role: 'user' } }, res, jest.fn());
        expect(res.statusCode).toBe(200);
        expect(notify).toHaveBeenCalledWith({ userId: 'boss', taskId: 't1', approvalId: 'apv1', reason: 'escalated' });
    });

    it('철회는 작업 소유자에게 revoked 로 알리고, 이관이 실패하면 알리지 않는다', async () => {
        const res = mockRes();
        await handler('/approvals/:approvalId/revoke')({ params: { approvalId: 'apv1' }, body: {}, user: { id: 'owner', role: 'user' } }, res, jest.fn());
        expect(notify).toHaveBeenCalledWith({ userId: 'owner', taskId: 't1', approvalId: 'apv1', reason: 'revoked' });

        notify.mockClear();
        registry.reassign.mockResolvedValueOnce(false);
        const res2 = mockRes();
        await handler('/approvals/:approvalId/reassign')({ params: { approvalId: 'apv1' }, body: { toUserId: 'peer' }, user: { id: 'admin1', role: 'admin' } }, res2, jest.fn());
        expect(res2.statusCode).toBe(404);
        expect(notify).not.toHaveBeenCalled();
    });
});

/** 보안 점검 A1-4 — 종전에는 남의 승인 id 를 알면 철회할 수 있었다(최근 목록에 없으면 검사를 건너뛰었다). */
describe('승인 철회의 주체', () => {
    const revoke = async (user: { id: string; role: string }) => {
        const res = mockRes();
        const next = jest.fn();
        await handler('/approvals/:approvalId/revoke')({ params: { approvalId: 'apv1' }, body: {}, user }, res, next);
        return { res, error: next.mock.calls[0]?.[0] };
    };

    it('소유자도 담당자도 아니면 거절하고, 철회도 알림도 하지 않는다', async () => {
        const { error } = await revoke({ id: 'stranger', role: 'user' });
        expect(error?.message).toBe('이 승인에 대한 권한이 없습니다');
        expect(registry.revoke).not.toHaveBeenCalled();
        expect(notify).not.toHaveBeenCalled();
    });

    it('담당자는 철회할 수 있고 소유자에게 알린다', async () => {
        registry.find.mockResolvedValueOnce({ ...pending, assigneeUserId: 'peer' });
        expect((await revoke({ id: 'peer', role: 'user' })).res.statusCode).toBe(200);
        expect(registry.revoke).toHaveBeenCalledWith('apv1', 'peer', false);
        expect(notify).toHaveBeenCalledWith({ userId: 'owner', taskId: 't1', approvalId: 'apv1', reason: 'revoked' });
    });

    it('관리자는 관리자 자격으로 철회하고, 없는 승인은 404 다', async () => {
        expect((await revoke({ id: 'root', role: 'admin' })).res.statusCode).toBe(200);
        expect(registry.revoke).toHaveBeenCalledWith('apv1', 'root', true);
        registry.find.mockResolvedValueOnce(undefined);
        expect((await revoke({ id: 'root', role: 'admin' })).res.statusCode).toBe(404);
    });
});
