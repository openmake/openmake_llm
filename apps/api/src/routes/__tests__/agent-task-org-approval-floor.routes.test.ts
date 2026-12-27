/**
 * 조직 승인 하한(129) 연결 — 라우트 진입점이 모두 withOrgApprovalFloor 를 지나 실행에 그 결과를 싣는지.
 *  - /execute: 요청 정책(+ 실행기) → 하한 결과
 *  - /resume(분기 뒤 재개 포함): 저장된 정책(+ 실행기) → 하한 결과. 저장값이 알 수 없는 값이면 정하지 않은 값으로 넘긴다.
 *  - 템플릿 실행(instantiate): 정책을 받지 않으므로 정하지 않은 값 → 하한 결과(종전엔 하한을 지나지 않았다)
 * 하한 계산 자체(조직 조회·기본값 비교·fail-open)는 services/agent-task/__tests__/org-approval-floor.test.ts 가 본다.
 * asyncHandler 는 promise 를 기다리지 않으므로 라우터 스택의 핸들러를 직접 부르고 매크로태스크로 체인을 흘려보낸다.
 */
const getAgentTask = jest.fn();
const createAgentTask = jest.fn(async () => true);
jest.mock('../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ getAgentTask, updateAgentTask: jest.fn(async () => undefined), getLatestAgentTaskStep: jest.fn(async () => null), createAgentTask }),
    getPool: () => ({}),
}));
jest.mock('../../data/repositories/agent-task-run-repository', () => ({
    AgentTaskRunRepository: jest.fn().mockImplementation(() => ({ claimForExecute: jest.fn(async () => ({ prev: 'failed', claimedAt: 'ts' })), revertClaim: jest.fn() })),
}));
jest.mock('../../services/agent-task/task-queue', () => ({
    dispatchAgentTask: jest.fn(async (entry: { run: () => Promise<unknown> }) => { await entry.run(); return 'started'; }),
    resolveQueuePriority: () => 0,
    getAgentTaskQueue: () => ({ cancelPending: () => false, position: () => null }),
}));
const execute = jest.fn(async (_input: Record<string, unknown>) => undefined);
jest.mock('../../services/AgentTaskService', () => ({ AgentTaskService: jest.fn().mockImplementation(() => ({ execute })) }));
const withOrgApprovalFloor = jest.fn();
jest.mock('../../services/agent-task/org-approval-floor', () => ({ withOrgApprovalFloor: (...a: unknown[]) => withOrgApprovalFloor(...a) }));
jest.mock('../../auth/ownership', () => ({ assertResourceOwnerOrAdmin: jest.fn() }));
const getTemplate = jest.fn();
jest.mock('../../data/repositories/agent-task-template-repository', () => ({
    ...jest.requireActual('../../data/repositories/agent-task-template-repository'),
    AgentTaskTemplateRepository: jest.fn().mockImplementation(() => ({ get: getTemplate })),
}));
jest.mock('../../services/org/membership-cache', () => ({ activeOrgFor: jest.fn(async () => null), membershipsFor: jest.fn(async () => []) }));
jest.mock('../../security/authorize', () => ({ assertCanAccess: jest.fn() }));

import taskRouter from '../agent-task.routes';
import templateRouter from '../agent-task-template.routes';

function handler(router: unknown, path: string, idx: number) {
    const layer = (router as any).stack.find((l: any) => l.route?.path === path && l.route.methods.post);
    const h = layer.route.stack[idx].handle as (req: any, res: any, next: any) => void;
    return async (req: any, res: any) => { h(req, res, jest.fn()); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
}
function mockRes() {
    const res: any = { statusCode: 200, body: undefined };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    return res;
}
const base = { id: 't1', user_id: 'u1', goal: 'g', max_turns: 5, status: 'failed', executor: null, input_files: null, input_images: null, plan: null,
    approval_policy: 'none', checkpoint: { conversation: [{ role: 'user', content: 'g' }], completedTurn: 1 } };
const req = (params: Record<string, string>, body: Record<string, unknown> = {}) => ({ params, body, user: { id: 'u1', role: 'user' } });
const lastInput = () => execute.mock.calls[execute.mock.calls.length - 1][0];

beforeEach(() => {
    jest.clearAllMocks();
    getAgentTask.mockResolvedValue(base);
    withOrgApprovalFloor.mockImplementation(async (_u: string, requested?: string) => requested);
    getTemplate.mockResolvedValue({ id: 'tpl1', user_id: 'u1', org_id: null, goal_template: '회의록 정리', params: [], max_turns: 7 });
});

describe('POST /:taskId/execute', () => {
    const run = handler(taskRouter, '/:taskId/execute', 1);
    it('요청 정책과 실행기를 하한 함수에 넘기고 그 결과로 실행한다', async () => {
        withOrgApprovalFloor.mockResolvedValue('high-risk');
        const res = mockRes();
        await run(req({ taskId: 't1' }, { approvalPolicy: 'none' }), res);
        expect(res.statusCode).toBe(202);
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', 'none', null);
        expect(lastInput()).toMatchObject({ approvalPolicy: 'high-risk' });
    });
    it('하한이 없으면 요청 그대로 — 정하지 않았으면 정하지 않은 채(실행기 기본값)', async () => {
        await run(req({ taskId: 't1' }), mockRes());
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', undefined, null);
        expect(lastInput().approvalPolicy).toBeUndefined();
    });
});

describe('POST /:taskId/resume', () => {
    const run = handler(taskRouter, '/:taskId/resume', 0);
    it('저장된 정책과 실행기를 하한 함수에 넘기고 그 결과로 이어 간다', async () => {
        withOrgApprovalFloor.mockResolvedValue('all');
        const res = mockRes();
        await run(req({ taskId: 't1' }), res);
        expect(res.statusCode).toBe(202);
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', 'none', null);
        expect(lastInput()).toMatchObject({ approvalPolicy: 'all', resume: expect.objectContaining({ fromTurn: 2 }) });
    });
    it('하한이 없으면 저장값 그대로 — 종전(서비스가 저장값으로 되살림)과 같은 값', async () => {
        await run(req({ taskId: 't1' }), mockRes());
        expect(lastInput()).toMatchObject({ approvalPolicy: 'none' });
    });
    it('저장값이 없거나 알 수 없는 값이면 정하지 않은 값으로 넘긴다', async () => {
        getAgentTask.mockResolvedValue({ ...base, approval_policy: 'everything' });
        await run(req({ taskId: 't1' }), mockRes());
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', undefined, null);
        expect(lastInput().approvalPolicy).toBeUndefined();
    });
});

describe('POST /api/agent-task-templates/:id/instantiate', () => {
    const run = handler(templateRouter, '/:id/instantiate', 1);
    it('정책 없이 하한 함수를 부르고(요청자 = 작업 소유자) 그 결과로 실행한다', async () => {
        withOrgApprovalFloor.mockResolvedValue('high-risk');
        const res = mockRes();
        await run(req({ id: 'tpl1' }, { values: {} }), res);
        expect(res.statusCode).toBe(201);
        expect(withOrgApprovalFloor).toHaveBeenCalledWith('u1', undefined);
        expect(createAgentTask).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', goal: '회의록 정리', maxTurns: 7 }));
        expect(lastInput()).toMatchObject({ userId: 'u1', goal: '회의록 정리', maxTurns: 7, approvalPolicy: 'high-risk' });
    });
    it('하한이 없으면 종전처럼 정책 없이(실행기 기본값) 실행한다', async () => {
        await run(req({ id: 'tpl1' }, { values: {} }), mockRes());
        expect(lastInput().approvalPolicy).toBeUndefined();
    });
    it('execute:false 면 하한을 묻지도 실행하지도 않는다', async () => {
        await run(req({ id: 'tpl1' }, { values: {}, execute: false }), mockRes());
        expect(withOrgApprovalFloor).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });
});
