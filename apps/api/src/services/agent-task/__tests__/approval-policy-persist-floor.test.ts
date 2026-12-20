/**
 * 재개 때 조직 하한이 올린 승인 정책을 행에도 남긴다 — 화면(effective_approval_policy = 저장값 우선)이 실제로 도는 정책을 보인다.
 * 재개 진입점(/resume·주차 재개·부팅 복구·후속 세그먼트)은 저장값에 withOrgApprovalFloor 를 걸어 실행에 넘기고, 그 값을
 * persistApprovalPolicy 가 받는다. 실제 하한 함수(resolveEffectivePolicy 포함)를 지나고 활성 조직·조직 정책·작업 행만 흉내 낸다.
 *  - 하한이 저장값(없으면 실행기 기본값)보다 엄격하게 올렸을 때만 쓴다.
 *  - 조직·하한이 없으면 아무것도 쓰지 않는다 — 저장·표시가 종전과 같다.
 *  - 조회·저장 실패는 실행을 막지 않는다(throw 하지 않는다).
 */
const activeOrgForStrict = jest.fn();
jest.mock('../../org/membership-cache', () => ({
    activeOrgForStrict: (...a: unknown[]) => activeOrgForStrict(...a),
    membershipsForStrict: jest.fn(async () => []),
}));
const listMock = jest.fn();
jest.mock('../../../data/repositories/organization-policy-repository', () => ({
    OrganizationPolicyRepository: jest.fn().mockImplementation(() => ({ list: listMock })),
}));
const getAgentTask = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}), getUnifiedDatabase: () => ({ getAgentTask }) }));
const setApprovalPolicy = jest.fn(async (_id: string, _p: string | null) => undefined);
jest.mock('../../../data/repositories/agent-task-park-repository', () => ({
    AgentTaskParkRepository: jest.fn().mockImplementation(() => ({ setApprovalPolicy })),
}));

import { withOrgApprovalFloor } from '../org-approval-floor';
import { displayedApprovalPolicy, persistApprovalPolicy, storedApprovalPolicy } from '../approval-policy-restore';
import { clearOrgPolicyCache } from '../../org/effective-policy';
import { LOCAL_BRIDGE } from '../../../config/local-bridge';

const ORG = { orgId: 'org-1', orgRole: 'member' };
const floor = (value: string) => [{ key: 'TOOL_APPROVAL_POLICY_MIN', value }];
const localBridge = LOCAL_BRIDGE as { ENABLED: boolean };
const savedLocal = localBridge.ENABLED;
const savedSandboxPolicy = process.env.TASK_SANDBOX_APPROVAL_POLICY;
const row = (over: Record<string, unknown> = {}) => ({ id: 't1', user_id: 'u1', executor: 'sandbox', approval_policy: 'none', progress: 40, ...over });

/** 재개 진입점과 같은 순서 — 저장값에 하한을 걸어 실행 입력을 만들고, 실행 입력 그대로 저장 규칙에 넘긴다 */
async function resumeWith(task: ReturnType<typeof row>): Promise<void> {
    getAgentTask.mockResolvedValue(task);
    const approvalPolicy = await withOrgApprovalFloor(String(task.user_id), storedApprovalPolicy(task.approval_policy), task.executor);
    await persistApprovalPolicy(task.id, { approvalPolicy, resume: { conversation: [], fromTurn: 2 } });
}

beforeEach(() => {
    clearOrgPolicyCache();
    jest.clearAllMocks();
    activeOrgForStrict.mockResolvedValue(ORG);
    listMock.mockResolvedValue([]);
    localBridge.ENABLED = true;
    delete process.env.TASK_SANDBOX_APPROVAL_POLICY;
});
afterAll(() => {
    localBridge.ENABLED = savedLocal;
    if (savedSandboxPolicy === undefined) delete process.env.TASK_SANDBOX_APPROVAL_POLICY; else process.env.TASK_SANDBOX_APPROVAL_POLICY = savedSandboxPolicy;
});

describe('재개 — 조직 하한이 올린 정책을 행에 남긴다', () => {
    it('저장값 none + 하한 high-risk → high-risk 를 남기고, 화면도 high-risk 를 보인다', async () => {
        listMock.mockResolvedValue(floor('high-risk'));
        await resumeWith(row());
        expect(setApprovalPolicy).toHaveBeenCalledWith('t1', 'high-risk');
        expect(displayedApprovalPolicy({ ...row(), approval_policy: setApprovalPolicy.mock.calls[0][1] }, { localExecutorEnabled: true, sandboxDefault: 'all' })).toBe('high-risk');
    });

    it('저장값 없음 + 설치본 기본값 none + 하한 high-risk → high-risk 를 남긴다(기본값보다 엄격)', async () => {
        process.env.TASK_SANDBOX_APPROVAL_POLICY = 'none';
        listMock.mockResolvedValue(floor('high-risk'));
        await resumeWith(row({ approval_policy: null }));
        expect(setApprovalPolicy).toHaveBeenCalledWith('t1', 'high-risk');
    });

    it('저장값 없음 + 설치본 기본값 all + 하한 high-risk → 기본값 all 로 돈다 — 쓰지 않는다(기본값을 고정하지 않는다)', async () => {
        listMock.mockResolvedValue(floor('high-risk'));
        await resumeWith(row({ approval_policy: null }));
        expect(setApprovalPolicy).not.toHaveBeenCalled();
    });

    it('로컬 실행기 작업의 기본값은 all — 저장값이 없고 하한 high-risk 면 쓰지 않는다', async () => {
        process.env.TASK_SANDBOX_APPROVAL_POLICY = 'none';
        listMock.mockResolvedValue(floor('high-risk'));
        await resumeWith(row({ approval_policy: null, executor: 'local' }));
        expect(setApprovalPolicy).not.toHaveBeenCalled();
    });

    it('하한이 저장값보다 느슨하면 쓰지 않는다', async () => {
        listMock.mockResolvedValue(floor('high-risk'));
        await resumeWith(row({ approval_policy: 'all' }));
        expect(setApprovalPolicy).not.toHaveBeenCalled();
    });
});

describe('재개 — 조직·하한이 없으면 저장이 종전과 같다(아무것도 쓰지 않는다)', () => {
    it.each([
        ['조직 없음', () => activeOrgForStrict.mockResolvedValue(null)],
        ['조직은 있고 하한 없음', () => listMock.mockResolvedValue([])],
    ])('%s', async (_name, arrange) => {
        arrange();
        for (const stored of ['none', 'high-risk', 'all', null]) {
            process.env.TASK_SANDBOX_APPROVAL_POLICY = 'none';
            await resumeWith(row({ approval_policy: stored }));
        }
        expect(setApprovalPolicy).not.toHaveBeenCalled();
    });
});

describe('persistApprovalPolicy — 처음 시작·실패', () => {
    it('처음 시작은 행을 읽지 않고 요청 정책을 남긴다(종전 규칙)', async () => {
        await persistApprovalPolicy('t1', { approvalPolicy: 'none' });
        expect(setApprovalPolicy).toHaveBeenCalledWith('t1', 'none');
        expect(getAgentTask).not.toHaveBeenCalled();
    });

    it('처음 시작에 정책이 없으면 비운다(null — 실행기 기본값)', async () => {
        await persistApprovalPolicy('t1', {});
        expect(setApprovalPolicy).toHaveBeenCalledWith('t1', null);
        expect(getAgentTask).not.toHaveBeenCalled();
    });

    it('재개에 정책이 실려 오지 않으면 행을 읽지도 쓰지도 않는다', async () => {
        await persistApprovalPolicy('t1', { resume: {} });
        expect(getAgentTask).not.toHaveBeenCalled();
        expect(setApprovalPolicy).not.toHaveBeenCalled();
    });

    it('행 조회 실패·행 없음·저장 실패는 throw 하지 않는다', async () => {
        getAgentTask.mockRejectedValueOnce(new Error('db down'));
        await expect(persistApprovalPolicy('t1', { approvalPolicy: 'all', resume: {} })).resolves.toBeUndefined();
        getAgentTask.mockResolvedValueOnce(undefined);
        await expect(persistApprovalPolicy('t1', { approvalPolicy: 'all', resume: {} })).resolves.toBeUndefined();
        expect(setApprovalPolicy).not.toHaveBeenCalled();
        setApprovalPolicy.mockRejectedValueOnce(new Error('write failed'));
        await expect(persistApprovalPolicy('t1', { approvalPolicy: 'none' })).resolves.toBeUndefined();
    });
});
