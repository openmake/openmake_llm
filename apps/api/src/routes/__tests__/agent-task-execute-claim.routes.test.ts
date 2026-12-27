/**
 * 실행 시작 원자화(2026-10-09 점검 ①) — /execute·/resume 는 조기 검사 뒤 claimForExecute 로 게이트하고, 0행이면 400·디스패치 없음.
 * asyncHandler 는 promise 를 기다리지 않으므로 라우터 스택의 핸들러를 직접 부르고 매크로태스크로 체인을 흘려보낸다.
 */
const getAgentTask = jest.fn();
const updateAgentTask = jest.fn(async () => undefined);
const getLatestAgentTaskStep = jest.fn(async (): Promise<unknown> => ({ step_number: 2, content: '' }));
jest.mock('../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ getAgentTask, updateAgentTask, getLatestAgentTaskStep }),
    getPool: () => ({}),
}));
const claimForExecute = jest.fn();
const revertClaim = jest.fn(async () => true);
jest.mock('../../data/repositories/agent-task-run-repository', () => ({
    AgentTaskRunRepository: jest.fn().mockImplementation(() => ({ claimForExecute, revertClaim })),
}));
const dispatchAgentTask = jest.fn();
jest.mock('../../services/agent-task/task-queue', () => ({
    dispatchAgentTask: (...a: unknown[]) => dispatchAgentTask(...a),
    resolveQueuePriority: () => 0,
    getAgentTaskQueue: () => ({ cancelPending: () => false, position: () => null }),
}));
const serviceExecute = jest.fn(async (_input: unknown) => undefined);
jest.mock('../../services/AgentTaskService', () => ({ AgentTaskService: jest.fn().mockImplementation(() => ({ execute: (input: unknown) => serviceExecute(input) })) }));
jest.mock('../../services/org/effective-policy', () => ({ resolveEffectivePolicy: async () => ({}), strictestApprovalPolicy: (p: unknown) => p }));
jest.mock('../../auth/ownership', () => ({ assertResourceOwnerOrAdmin: jest.fn() }));

import router from '../agent-task.routes';

function handler(method: 'post', path: string, idx: number) {
    const layer = (router as any).stack.find((l: any) => l.route?.path === path && l.route.methods[method]);
    const h = layer.route.stack[idx].handle as (req: any, res: any, next: any) => void;
    return async (req: any, res: any, next: any) => { h(req, res, next); for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };
}
function mockRes() {
    const res: any = { statusCode: 200, body: undefined };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    return res;
}
const base = { id: 't1', user_id: 'u1', goal: 'g', max_turns: 5, status: 'failed', executor: null, input_files: null, input_images: null, plan: null,
    checkpoint: { conversation: [{ role: 'user', content: 'g' }], completedTurn: 1 } };
const claim = { prev: 'failed', claimedAt: 'ts' };
const req = (body: Record<string, unknown> = {}) => ({ params: { taskId: 't1' }, body, user: { id: 'u1', role: 'user' } });

beforeEach(() => { jest.clearAllMocks(); getAgentTask.mockResolvedValue(base); claimForExecute.mockResolvedValue(claim); dispatchAgentTask.mockResolvedValue('started'); });

describe('POST /:taskId/execute', () => {
    const execute = handler('post', '/:taskId/execute', 1);
    it('claim 성공이면 202 이고 pending 리셋 없이 디스패치한다', async () => {
        const res = mockRes();
        await execute(req({ approvalPolicy: 'high-risk' }), res, jest.fn());
        expect(res.statusCode).toBe(202);
        expect(claimForExecute).toHaveBeenCalledWith('t1', { resetProgress: true, reason: 'execute claim' });
        expect(updateAgentTask).not.toHaveBeenCalled();
        expect(dispatchAgentTask).toHaveBeenCalledTimes(1);
    });
    it('claim 0행이면 400 이고 디스패치하지 않는다(동시 /execute 의 두 번째)', async () => {
        claimForExecute.mockResolvedValue(null);
        const res = mockRes();
        await execute(req(), res, jest.fn());
        expect(res.statusCode).toBe(400);
        expect(dispatchAgentTask).not.toHaveBeenCalled();
    });
    it('이미 running 이면 claim 전에 400', async () => {
        getAgentTask.mockResolvedValue({ ...base, status: 'running' });
        const res = mockRes();
        await execute(req(), res, jest.fn());
        expect(res.statusCode).toBe(400);
        expect(claimForExecute).not.toHaveBeenCalled();
    });
    it('completed 는 전용 메시지로 400', async () => {
        getAgentTask.mockResolvedValue({ ...base, status: 'completed' });
        const res = mockRes();
        await execute(req(), res, jest.fn());
        expect(res.statusCode).toBe(400);
        expect(res.body.error).toMatchObject({ message: expect.stringContaining('완료'), details: { reason: 'TASK_ALREADY_COMPLETED' } });
        expect(claimForExecute).not.toHaveBeenCalled();
    });
    it('큐가 duplicate 를 돌려주면 400 이고 claim 을 되돌린다(종료 정리 중 재시도 — queued 고아 방지)', async () => {
        dispatchAgentTask.mockResolvedValue('duplicate');
        const res = mockRes();
        await execute(req(), res, jest.fn());
        expect(res.statusCode).toBe(400);
        expect(revertClaim).toHaveBeenCalledWith('t1', claim);
    });
    it('디스패치가 받아들여지면 claim 을 되돌리지 않는다', async () => {
        const res = mockRes();
        await execute(req(), res, jest.fn());
        expect(revertClaim).not.toHaveBeenCalled();
    });
});

describe('POST /:taskId/resume', () => {
    const resume = handler('post', '/:taskId/resume', 0);
    it('claim(progress 유지) 뒤 202', async () => {
        const res = mockRes();
        await resume(req(), res, jest.fn());
        expect(res.statusCode).toBe(202);
        expect(claimForExecute).toHaveBeenCalledWith('t1', { resetProgress: false, reason: 'resume claim' });
        expect(dispatchAgentTask).toHaveBeenCalledTimes(1);
    });
    it.each([
        ['번호가 하나 비어 있으면(0, 2) 마지막 번호 다음부터', { step_number: 2, content: '' }, 3],
        ['스텝이 없으면 0부터', null, 0],
    ])('스텝 번호: %s 잇는다', async (_name, latest, fromStep) => {
        getLatestAgentTaskStep.mockResolvedValueOnce(latest);
        await resume(req(), mockRes(), jest.fn());
        await (dispatchAgentTask.mock.calls[0][0] as { run: () => Promise<void> }).run();
        expect(serviceExecute).toHaveBeenCalledWith(expect.objectContaining({ resume: expect.objectContaining({ fromTurn: 2, fromStep }) }));
    });
    it('번호는 작업을 차지한 뒤에 읽는다 — 앞 실행의 종료 정리가 그 사이에 남긴 스텝과 겹치지 않게', async () => {
        await resume(req(), mockRes(), jest.fn());
        expect(getLatestAgentTaskStep.mock.invocationCallOrder[0]).toBeGreaterThan(claimForExecute.mock.invocationCallOrder[0]);
    });
    it('번호를 읽지 못하면 차지한 것을 되돌리고 오류를 낸다 — 대기 중으로 남지 않는다', async () => {
        getLatestAgentTaskStep.mockRejectedValueOnce(new Error('DB 끊김'));
        const next = jest.fn();
        await resume(req(), mockRes(), next);
        expect(revertClaim).toHaveBeenCalledWith('t1', claim);
        expect(dispatchAgentTask).not.toHaveBeenCalled();
        expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'DB 끊김' }));
    });
    it('claim 0행이면 400·디스패치 없음', async () => {
        claimForExecute.mockResolvedValue(null);
        const res = mockRes();
        await resume(req(), res, jest.fn());
        expect(res.statusCode).toBe(400);
        expect(dispatchAgentTask).not.toHaveBeenCalled();
    });
    it('체크포인트가 없으면 claim 전에 400', async () => {
        getAgentTask.mockResolvedValue({ ...base, checkpoint: null });
        const res = mockRes();
        await resume(req(), res, jest.fn());
        expect(res.statusCode).toBe(400);
        expect(res.body.error.details).toEqual({ reason: 'TASK_NOT_RESUMABLE' });
        expect(claimForExecute).not.toHaveBeenCalled();
    });
    it('큐가 duplicate 를 돌려주면 400 이고 claim 을 되돌린다', async () => {
        dispatchAgentTask.mockResolvedValue('duplicate');
        const res = mockRes();
        await resume(req(), res, jest.fn());
        expect(res.statusCode).toBe(400);
        expect(revertClaim).toHaveBeenCalledWith('t1', claim);
    });
});
