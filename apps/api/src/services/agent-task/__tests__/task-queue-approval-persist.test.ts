/**
 * 승인 정책은 실행 디스패치(dispatchAgentTask)가 행에 남긴다 — 대기열에 넣는 시점이라 재시작으로 대기열이 사라져도 부팅 복구가
 * 같은 정책으로 돈다(종전엔 실행 시작 때 남겨, 대기 중 증발한 작업은 요청 정책이 행에 없었다). 저장은 persistApprovalPolicy 한 곳.
 *  - 즉시 시작(큐 꺼짐·자리 있음)과 대기열 등록 모두 남긴다. 버려진 제출(duplicate)은 건드리지 않는다.
 *  - 처음 시작이면 요청 정책(없으면 비움), 재개면 하한이 저장값보다 엄격하게 올렸을 때만.
 *  - approval 을 싣지 않은 디스패치는 행을 건드리지 않는다.
 */
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';

jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return { ...actual, AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, QUEUE_ENABLED: true, QUEUE_GLOBAL_MAX: 4, QUEUE_USER_MAX: 1 } };
});
const updateAgentTask = jest.fn(async (..._a: unknown[]) => undefined);
const getAgentTask = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({
    getPool: () => ({}),
    getUnifiedDatabase: () => ({ updateAgentTask: (...a: unknown[]) => updateAgentTask(...a), getAgentTask: (...a: unknown[]) => getAgentTask(...a) }),
}));
const setApprovalPolicy = jest.fn(async (_id: string, _p: string | null) => undefined);
jest.mock('../../../data/repositories/agent-task-park-repository', () => ({
    AgentTaskParkRepository: jest.fn().mockImplementation(() => ({ setApprovalPolicy })),
}));

import { dispatchAgentTask } from '../task-queue';

const limits = AGENT_TASK_LIMITS as { QUEUE_ENABLED: boolean };
function job() {
    let finish = (): void => undefined;
    const run = () => new Promise<void>((resolve) => { finish = () => resolve(); });
    return { run, finish: async () => { finish(); await new Promise((r) => setImmediate(r)); } };
}

beforeEach(() => {
    jest.clearAllMocks();
    limits.QUEUE_ENABLED = true;
});

describe('dispatchAgentTask — 승인 정책을 행에 남긴다', () => {
    it('대기열에 들어간 작업도 요청 정책을 남긴다(재시작으로 대기열이 사라져도 복구가 같은 정책으로)', async () => {
        const a = job();
        expect(await dispatchAgentTask({ taskId: 'q-a', userId: 'u-q', approval: { approvalPolicy: 'all' }, run: a.run })).toBe('started');
        const b = job();
        expect(await dispatchAgentTask({ taskId: 'q-b', userId: 'u-q', approval: { approvalPolicy: 'none' }, run: b.run })).toBe('queued');
        expect(updateAgentTask).toHaveBeenCalledWith('q-b', expect.objectContaining({ status: 'queued' }));
        expect(setApprovalPolicy).toHaveBeenCalledWith('q-a', 'all');
        expect(setApprovalPolicy).toHaveBeenCalledWith('q-b', 'none');
        await a.finish();
        await b.finish();
    });

    it('큐가 꺼져 있어도(즉시 시작) 남긴다 — 정하지 않았으면 비운다', async () => {
        limits.QUEUE_ENABLED = false;
        const a = job();
        expect(await dispatchAgentTask({ taskId: 'd-a', userId: 'u-d', approval: { approvalPolicy: 'high-risk' }, run: a.run })).toBe('started');
        const b = job();
        expect(await dispatchAgentTask({ taskId: 'd-b', userId: 'u-d', approval: {}, run: b.run })).toBe('started');
        expect(setApprovalPolicy).toHaveBeenCalledWith('d-a', 'high-risk');
        expect(setApprovalPolicy).toHaveBeenCalledWith('d-b', null);
        await a.finish();
        await b.finish();
    });

    it.each([true, false])('버려진 제출(duplicate)은 정책을 건드리지 않는다 — 큐 %s', async (queueOn) => {
        limits.QUEUE_ENABLED = queueOn;
        const a = job();
        await dispatchAgentTask({ taskId: `dup-${queueOn}`, userId: `u-dup-${queueOn}`, approval: { approvalPolicy: 'none' }, run: a.run });
        setApprovalPolicy.mockClear();
        expect(await dispatchAgentTask({ taskId: `dup-${queueOn}`, userId: `u-dup-${queueOn}`, approval: { approvalPolicy: 'all' }, run: job().run })).toBe('duplicate');
        expect(setApprovalPolicy).not.toHaveBeenCalled();
        await a.finish();
    });

    it('재개는 하한이 저장값보다 엄격하게 올렸을 때만 남긴다', async () => {
        getAgentTask.mockResolvedValue({ id: 'r-a', executor: 'sandbox', approval_policy: 'none' });
        const a = job();
        await dispatchAgentTask({ taskId: 'r-a', userId: 'u-r1', approval: { approvalPolicy: 'high-risk', resume: true }, run: a.run });
        expect(setApprovalPolicy).toHaveBeenCalledWith('r-a', 'high-risk');
        setApprovalPolicy.mockClear();
        getAgentTask.mockResolvedValue({ id: 'r-b', executor: 'sandbox', approval_policy: 'high-risk' });
        const b = job();
        await dispatchAgentTask({ taskId: 'r-b', userId: 'u-r2', approval: { approvalPolicy: 'high-risk', resume: true }, run: b.run });
        expect(setApprovalPolicy).not.toHaveBeenCalled();
        await a.finish();
        await b.finish();
    });

    it('approval 을 싣지 않은 디스패치는 행을 읽지도 쓰지도 않는다', async () => {
        const a = job();
        await dispatchAgentTask({ taskId: 'n-a', userId: 'u-n', run: a.run });
        expect(setApprovalPolicy).not.toHaveBeenCalled();
        expect(getAgentTask).not.toHaveBeenCalled();
        await a.finish();
    });

    it('저장 실패는 디스패치를 막지 않는다', async () => {
        setApprovalPolicy.mockRejectedValueOnce(new Error('write failed'));
        const a = job();
        await expect(dispatchAgentTask({ taskId: 'f-a', userId: 'u-f', approval: { approvalPolicy: 'none' }, run: a.run })).resolves.toBe('started');
        await a.finish();
    });
});
