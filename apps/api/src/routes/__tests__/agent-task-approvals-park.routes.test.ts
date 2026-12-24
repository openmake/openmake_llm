/**
 * 질문 응답 대기 주차(F16.7) — 승인함의 답·승인·거절이 저장되면 그 작업이 주차 중일 때 재개를 시도한다.
 * 재개 실패는 응답을 막지 않는다(결정은 이미 저장, 스윕이 재시도). asyncHandler 는 promise 를 기다리지 않아 흘려보낸다.
 */
const pending = { approvalId: 'apv1', taskId: 't1', userId: 'u1', toolName: 'ask_human', args: {} };
const registry = {
    get: jest.fn(async () => pending),
    answer: jest.fn(async () => true),
    approve: jest.fn(async () => true),
    reject: jest.fn(async () => true),
    approveParked: jest.fn(async (_taskId: string, _userId: string) => true),
    setAutoApprove: jest.fn(),
};
jest.mock('../../services/task-sandbox/approval-gate', () => ({ getApprovalRegistry: () => registry }));
const resumeParkedTask = jest.fn();
jest.mock('../../services/agent-task/hitl-park', () => ({ resumeParkedTask: (id: string) => resumeParkedTask(id) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../agent-task.helpers', () => ({ ...jest.requireActual('../agent-task.helpers'), loadOwnedTask: async () => ({ id: 't1', user_id: 'owner-1' }) }));
const answerHandoffQuestion = jest.fn();
jest.mock('../../services/task-sandbox/browser-handoff-answer', () => ({ answerHandoffQuestion: (input: unknown) => answerHandoffQuestion(input) }));

import { approvalsRouter as router } from '../agent-task-approvals.routes';
import { APPROVAL_REJECT_REASON_MAX_CHARS } from '../../config/agent-task-approval';

function handler(path: string) {
    const layer = (router as any).stack.find((l: any) => l.route?.path === path);
    const stack = layer.route.stack;
    const h = stack[stack.length - 1].handle as (req: any, res: any, next: any) => void;
    return async (req: any, res: any, next: any) => { h(req, res, next); for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };
}
function mockRes() {
    const res: any = { statusCode: 200 };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    return res;
}
const user = { id: 'u1', role: 'user' };

beforeEach(() => jest.clearAllMocks());

describe('승인 결정 후 주차 작업 재개', () => {
    it('answer 는 결정 저장 후 재개 결과를 resumed 로 돌려준다', async () => {
        resumeParkedTask.mockResolvedValue(true);
        const res = mockRes();
        await handler('/approvals/:approvalId/answer')({ params: { approvalId: 'apv1' }, body: { text: '서울' }, user }, res, jest.fn());
        expect(registry.answer).toHaveBeenCalledWith('apv1', '서울', 'u1');
        expect(resumeParkedTask).toHaveBeenCalledWith('t1');
        expect(res.body.data).toEqual({ approvalId: 'apv1', answered: true, resumed: true });
    });

    it('선택지가 정해진 질문(역할 모델 전환)은 번호·라벨을 선택지 id 로 바꿔 저장하고, 알아보지 못한 답은 400(질문은 그대로)', async () => {
        const fixed = { ...pending, toolName: 'model_switch', args: { answerChoices: ['local_once', 'local_always', 'retry', 'abort'], answerChoiceLabels: { retry: '다시 시도' } } };
        registry.get.mockResolvedValue(fixed as never);
        resumeParkedTask.mockResolvedValue(true);
        try {
            await handler('/approvals/:approvalId/answer')({ params: { approvalId: 'apv1' }, body: { text: '2' }, user }, mockRes(), jest.fn());
            expect(registry.answer).toHaveBeenLastCalledWith('apv1', 'local_always', 'u1');
            await handler('/approvals/:approvalId/answer')({ params: { approvalId: 'apv1' }, body: { text: '다시 시도' }, user }, mockRes(), jest.fn());
            expect(registry.answer).toHaveBeenLastCalledWith('apv1', 'retry', 'u1');
            const res = mockRes();
            await handler('/approvals/:approvalId/answer')({ params: { approvalId: 'apv1' }, body: { text: '글쎄요' }, user }, res, jest.fn());
            expect(res.statusCode).toBe(400);
            expect(registry.answer).toHaveBeenCalledTimes(2);
        } finally {
            registry.get.mockResolvedValue(pending);
        }
    });

    it('approve/reject 도 재개를 시도하고, 재개 실패는 resumed:false 로 응답한다', async () => {
        resumeParkedTask.mockRejectedValue(new Error('dispatch down'));
        const res = mockRes();
        await handler('/approvals/:approvalId/:decision')({ params: { approvalId: 'apv1', decision: 'reject' }, body: {}, user }, res, jest.fn());
        expect(registry.reject).toHaveBeenCalled();
        expect(res.body.data).toEqual({ approvalId: 'apv1', decision: 'reject', resumed: false });
    });

    it('reject 는 본문의 사유를 다듬어 넘기고(상한에서 자름), approve 는 사유를 넘기지 않는다', async () => {
        resumeParkedTask.mockResolvedValue(false);
        await handler('/approvals/:approvalId/:decision')({ params: { approvalId: 'apv1', decision: 'reject' }, body: { reason: '  운영 DB 는 건드리지 마  ' }, user }, mockRes(), jest.fn());
        expect(registry.reject).toHaveBeenLastCalledWith('apv1', 'u1', '운영 DB 는 건드리지 마');
        await handler('/approvals/:approvalId/:decision')({ params: { approvalId: 'apv1', decision: 'reject' }, body: { reason: 'x'.repeat(5000) }, user }, mockRes(), jest.fn());
        expect((registry.reject.mock.calls.at(-1) as unknown[])[2]).toHaveLength(APPROVAL_REJECT_REASON_MAX_CHARS);
        await handler('/approvals/:approvalId/:decision')({ params: { approvalId: 'apv1', decision: 'reject' }, body: { reason: 42 }, user }, mockRes(), jest.fn());
        expect(registry.reject).toHaveBeenLastCalledWith('apv1', 'u1', undefined);
        await handler('/approvals/:approvalId/:decision')({ params: { approvalId: 'apv1', decision: 'approve' }, body: { reason: '무시' }, user }, mockRes(), jest.fn());
        expect(registry.approve).toHaveBeenLastCalledWith('apv1', 'u1');
    });

    it('결정 저장에 실패하면 재개하지 않는다', async () => {
        registry.approve.mockResolvedValueOnce(false);
        const res = mockRes();
        await handler('/approvals/:approvalId/:decision')({ params: { approvalId: 'apv1', decision: 'approve' }, body: {}, user }, res, jest.fn());
        expect(res.statusCode).toBe(404);
        expect(resumeParkedTask).not.toHaveBeenCalled();
    });
});

describe('브라우저 조작을 부탁한 질문의 글 답(고칠 것 5)', () => {
    const handoff = { ...pending, args: { handoff: 'browser' } };
    it('반환 경로와 같은 저장 → 깨움 → 결과 스텝 → 소비 순서를 쓰고, 소비된 답으로 넘기는 일반 answer 를 부르지 않는다', async () => {
        registry.get.mockResolvedValueOnce(handoff);
        answerHandoffQuestion.mockResolvedValueOnce({ answer: 'answered', resumed: false });
        const res = mockRes();
        await handler('/approvals/:approvalId/answer')({ params: { approvalId: 'apv1' }, body: { text: '로그인했습니다' }, user }, res, jest.fn());
        expect(answerHandoffQuestion).toHaveBeenCalledWith({ taskId: 't1', approvalId: 'apv1', text: '로그인했습니다', actorId: 'u1' });
        expect(registry.answer).not.toHaveBeenCalled();
        expect(res.body.data).toEqual({ approvalId: 'apv1', answered: true, resumed: false });
    });

    it('저장에 실패하면 503, 닫힌 질문이면 404 — 다시 보낸 같은 답은 그대로 받는다', async () => {
        for (const [answer, status] of [['failed', 503], ['expired', 404], ['already_answered', 200]] as const) {
            registry.get.mockResolvedValueOnce(handoff);
            answerHandoffQuestion.mockResolvedValueOnce({ answer, resumed: false });
            const res = mockRes();
            await handler('/approvals/:approvalId/answer')({ params: { approvalId: 'apv1' }, body: { text: '다시' }, user }, res, jest.fn());
            expect(res.statusCode).toBe(status);
        }
    });
});

describe('이 작업 계속 허용(auto-approve) — 승인을 기다리다 주차된 작업', () => {
    const press = async (body: Record<string, unknown> = {}) => {
        const res = mockRes();
        await handler('/:taskId/approvals/auto-approve')({ params: { taskId: 't1' }, body, user }, res, jest.fn());
        return res.body.data;
    };

    it('저장된 승인을 작업 소유자 것으로 닫고, 자동승인을 켠 뒤 재개한다', async () => {
        registry.approveParked.mockResolvedValue(true);
        resumeParkedTask.mockResolvedValue(true);
        expect(await press()).toEqual({ taskId: 't1', autoApprove: true, resumed: true });
        expect(registry.approveParked).toHaveBeenCalledWith('t1', 'owner-1');
        expect(registry.setAutoApprove.mock.invocationCallOrder[0]).toBeLessThan(resumeParkedTask.mock.invocationCallOrder[0]);
    });

    it('닫을 승인이 없거나 질문이 남았거나 끄는 요청이면 재개하지 않는다', async () => {
        registry.approveParked.mockResolvedValue(false);
        expect(await press()).toEqual({ taskId: 't1', autoApprove: true, resumed: false });
        expect(await press({ enabled: false })).toEqual({ taskId: 't1', autoApprove: false, resumed: false });
        expect(registry.approveParked).toHaveBeenCalledTimes(1);
        expect(resumeParkedTask).not.toHaveBeenCalled();
    });
});
