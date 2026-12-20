/**
 * 실행 입력(승인 정책·추론 수준)은 실행 디스패치(dispatchAgentTask)가 행에 남긴다 — 대기열에 넣는 시점이라 재시작으로 대기열이 사라져도
 * 부팅 복구가 같은 값으로 돈다(종전엔 실행 시작 때 남겨, 대기 중 증발한 작업은 요청 값이 행에 없었다). 저장은 값마다 한 곳
 * (persistApprovalPolicy·persistThinkingLevel).
 *  - 즉시 시작(큐 꺼짐·자리 있음)과 대기열 등록 모두 남긴다. 버려진 제출(duplicate)은 건드리지 않는다.
 *  - 처음 시작이면 요청 값(없으면 비움). 재개면 정책은 하한이 저장값보다 엄격하게 올렸을 때만, 추론 수준은 쓰지 않는다.
 *  - persist 를 싣지 않은 디스패치는 행을 건드리지 않는다.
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
const setThinkingLevel = jest.fn(async (_id: string, _l: string | null) => undefined);
jest.mock('../../../data/repositories/agent-task-park-repository', () => ({
    AgentTaskParkRepository: jest.fn().mockImplementation(() => ({ setApprovalPolicy, setThinkingLevel })),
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
        expect(await dispatchAgentTask({ taskId: 'q-a', userId: 'u-q', persist: { approvalPolicy: 'all', thinkingLevel: undefined }, run: a.run })).toBe('started');
        const b = job();
        expect(await dispatchAgentTask({ taskId: 'q-b', userId: 'u-q', persist: { approvalPolicy: 'none', thinkingLevel: undefined }, run: b.run })).toBe('queued');
        expect(updateAgentTask).toHaveBeenCalledWith('q-b', expect.objectContaining({ status: 'queued' }));
        expect(setApprovalPolicy).toHaveBeenCalledWith('q-a', 'all');
        expect(setApprovalPolicy).toHaveBeenCalledWith('q-b', 'none');
        await a.finish();
        await b.finish();
    });

    it('큐가 꺼져 있어도(즉시 시작) 남긴다 — 정하지 않았으면 비운다', async () => {
        limits.QUEUE_ENABLED = false;
        const a = job();
        expect(await dispatchAgentTask({ taskId: 'd-a', userId: 'u-d', persist: { approvalPolicy: 'high-risk', thinkingLevel: undefined }, run: a.run })).toBe('started');
        const b = job();
        expect(await dispatchAgentTask({ taskId: 'd-b', userId: 'u-d', persist: { approvalPolicy: undefined, thinkingLevel: undefined }, run: b.run })).toBe('started');
        expect(setApprovalPolicy).toHaveBeenCalledWith('d-a', 'high-risk');
        expect(setApprovalPolicy).toHaveBeenCalledWith('d-b', null);
        await a.finish();
        await b.finish();
    });

    it.each([true, false])('버려진 제출(duplicate)은 정책·추론 수준을 건드리지 않는다 — 큐 %s', async (queueOn) => {
        limits.QUEUE_ENABLED = queueOn;
        const a = job();
        await dispatchAgentTask({ taskId: `dup-${queueOn}`, userId: `u-dup-${queueOn}`, persist: { approvalPolicy: 'none', thinkingLevel: 'low' }, run: a.run });
        setApprovalPolicy.mockClear();
        setThinkingLevel.mockClear();
        expect(await dispatchAgentTask({ taskId: `dup-${queueOn}`, userId: `u-dup-${queueOn}`, persist: { approvalPolicy: 'all', thinkingLevel: 'high' }, run: job().run })).toBe('duplicate');
        expect(setApprovalPolicy).not.toHaveBeenCalled();
        expect(setThinkingLevel).not.toHaveBeenCalled();
        await a.finish();
    });

    it('재개는 하한이 저장값보다 엄격하게 올렸을 때만 남긴다', async () => {
        getAgentTask.mockResolvedValue({ id: 'r-a', executor: 'sandbox', approval_policy: 'none' });
        const a = job();
        await dispatchAgentTask({ taskId: 'r-a', userId: 'u-r1', persist: { approvalPolicy: 'high-risk', thinkingLevel: undefined, resume: true }, run: a.run });
        expect(setApprovalPolicy).toHaveBeenCalledWith('r-a', 'high-risk');
        setApprovalPolicy.mockClear();
        getAgentTask.mockResolvedValue({ id: 'r-b', executor: 'sandbox', approval_policy: 'high-risk' });
        const b = job();
        await dispatchAgentTask({ taskId: 'r-b', userId: 'u-r2', persist: { approvalPolicy: 'high-risk', thinkingLevel: undefined, resume: true }, run: b.run });
        expect(setApprovalPolicy).not.toHaveBeenCalled();
        await a.finish();
        await b.finish();
    });

    it('persist 를 싣지 않은 디스패치는 행을 읽지도 쓰지도 않는다', async () => {
        const a = job();
        await dispatchAgentTask({ taskId: 'n-a', userId: 'u-n', run: a.run });
        expect(setApprovalPolicy).not.toHaveBeenCalled();
        expect(setThinkingLevel).not.toHaveBeenCalled();
        expect(getAgentTask).not.toHaveBeenCalled();
        await a.finish();
    });

    it('저장 실패는 디스패치를 막지 않는다', async () => {
        setApprovalPolicy.mockRejectedValueOnce(new Error('write failed'));
        setThinkingLevel.mockRejectedValueOnce(new Error('write failed'));
        const a = job();
        await expect(dispatchAgentTask({ taskId: 'f-a', userId: 'u-f', persist: { approvalPolicy: 'none', thinkingLevel: 'low' }, run: a.run })).resolves.toBe('started');
        await a.finish();
    });
});

describe('dispatchAgentTask — 추론 수준을 행에 남긴다', () => {
    it.each([true, false])('대기열 등록·즉시 시작 모두 요청 수준을 남긴다 — 큐 %s', async (queueOn) => {
        limits.QUEUE_ENABLED = queueOn;
        const a = job();
        await dispatchAgentTask({ taskId: `t-a-${queueOn}`, userId: `u-t-${queueOn}`, persist: { approvalPolicy: undefined, thinkingLevel: 'high' }, run: a.run });
        const b = job();
        const outcome = await dispatchAgentTask({ taskId: `t-b-${queueOn}`, userId: `u-t-${queueOn}`, persist: { approvalPolicy: undefined, thinkingLevel: 'medium' }, run: b.run });
        expect(outcome).toBe(queueOn ? 'queued' : 'started');
        expect(setThinkingLevel).toHaveBeenCalledWith(`t-a-${queueOn}`, 'high');
        expect(setThinkingLevel).toHaveBeenCalledWith(`t-b-${queueOn}`, 'medium');
        await a.finish();
        await b.finish();
    });

    it('처음 시작에 수준이 없으면 비운다 — 이전 실행의 값이 복구에 쓰이지 않게', async () => {
        const a = job();
        await dispatchAgentTask({ taskId: 't-n', userId: 'u-tn', persist: { approvalPolicy: 'none', thinkingLevel: undefined }, run: a.run });
        expect(setThinkingLevel).toHaveBeenCalledWith('t-n', null);
        await a.finish();
    });

    it('재개는 추론 수준을 덮지 않는다(처음 값 유지)', async () => {
        getAgentTask.mockResolvedValue({ id: 't-r', executor: 'sandbox', approval_policy: 'none' });
        const a = job();
        await dispatchAgentTask({ taskId: 't-r', userId: 'u-tr', persist: { approvalPolicy: 'none', thinkingLevel: 'low', resume: true }, run: a.run });
        expect(setThinkingLevel).not.toHaveBeenCalled();
        await a.finish();
    });

    it('처음부터 다시 시작하는 복구(resume: false)는 넘긴 저장값을 그대로 다시 쓴다 — 비우지 않는다', async () => {
        const a = job();
        await dispatchAgentTask({ taskId: 't-f', userId: 'u-tf', persist: { approvalPolicy: 'none', thinkingLevel: 'medium', resume: false }, run: a.run });
        expect(setThinkingLevel).toHaveBeenCalledWith('t-f', 'medium');
        await a.finish();
    });
});
