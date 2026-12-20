/**
 * withOrgApprovalFloor — 에이전트 작업이 시작·재개되는 모든 진입점이 부르는 조직 승인 하한(129) 합치기.
 * 실제 resolveEffectivePolicy(행 파싱 → 병합 → fail-open)를 지나게 활성 조직·조직 정책 저장소만 흉내 낸다.
 *  - 조직·하한이 없으면 요청 값을 그대로 돌려준다(정하지 않은 값도 그대로 — 실행기 기본값). 운영 조직 정책 0건에서 회귀 0 의 근거.
 *  - 하한이 있으면 요청 값(없으면 이 실행이 실제로 쓸 기본값)과 하한 중 더 엄격한 쪽 — 하한이 설치본 기본값을 풀지 않는다.
 *  - 조회 실패는 fail-open(하한 없음) — 작업을 막지 않는다.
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
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));

import { withOrgApprovalFloor } from '../org-approval-floor';
import { clearOrgPolicyCache } from '../../org/effective-policy';
import { LOCAL_BRIDGE } from '../../../config/local-bridge';

const ORG = { orgId: 'org-1', orgRole: 'member' };
const floor = (value: unknown) => [{ key: 'TOOL_APPROVAL_POLICY_MIN', value }];
const localBridge = LOCAL_BRIDGE as { ENABLED: boolean };
const savedLocal = localBridge.ENABLED;
const savedSandboxPolicy = process.env.TASK_SANDBOX_APPROVAL_POLICY;

beforeEach(() => {
    clearOrgPolicyCache();
    activeOrgForStrict.mockReset().mockResolvedValue(ORG);
    listMock.mockReset().mockResolvedValue([]);
    localBridge.ENABLED = false;
    delete process.env.TASK_SANDBOX_APPROVAL_POLICY;
});
afterAll(() => {
    localBridge.ENABLED = savedLocal;
    if (savedSandboxPolicy === undefined) delete process.env.TASK_SANDBOX_APPROVAL_POLICY; else process.env.TASK_SANDBOX_APPROVAL_POLICY = savedSandboxPolicy;
});

describe('withOrgApprovalFloor — 하한이 없으면 그대로', () => {
    it.each([undefined, 'none', 'high-risk', 'all'] as const)('활성 조직이 없으면 %s 그대로', async (requested) => {
        activeOrgForStrict.mockResolvedValue(null);
        await expect(withOrgApprovalFloor('u1', requested)).resolves.toBe(requested);
        expect(activeOrgForStrict).toHaveBeenCalledWith('u1', expect.any(Number));
        expect(listMock).not.toHaveBeenCalled();
    });

    it.each([undefined, 'none'] as const)('조직에 하한 키가 없으면 %s 그대로(정하지 않은 값은 실행기 기본값으로 남긴다)', async (requested) => {
        await expect(withOrgApprovalFloor('u1', requested, 'local')).resolves.toBe(requested);
    });

    it('깨진 하한 값은 무시한다', async () => {
        listMock.mockResolvedValue(floor('everything'));
        await expect(withOrgApprovalFloor('u1', 'none')).resolves.toBe('none');
    });
});

describe('withOrgApprovalFloor — 하한과 더 엄격한 쪽', () => {
    it.each([
        ['high-risk', 'none', 'high-risk'],
        ['high-risk', 'high-risk', 'high-risk'],
        ['high-risk', 'all', 'all'],
        ['all', 'none', 'all'],
        ['none', 'high-risk', 'high-risk'],
    ] as const)('하한 %s · 요청 %s → %s', async (min, requested, expected) => {
        listMock.mockResolvedValue(floor(min));
        await expect(withOrgApprovalFloor('u1', requested)).resolves.toBe(expected);
        expect(listMock).toHaveBeenCalledWith('org-1');
    });

    it('요청이 없으면 서버 샌드박스 기본값과 비교한다 — 기본값 none 이면 하한 high-risk', async () => {
        listMock.mockResolvedValue(floor('high-risk'));
        process.env.TASK_SANDBOX_APPROVAL_POLICY = 'none';
        await expect(withOrgApprovalFloor('u1', undefined)).resolves.toBe('high-risk');
    });

    it('요청이 없고 샌드박스 기본값이 all 이면 all — 하한이 기본값을 풀지 않는다', async () => {
        listMock.mockResolvedValue(floor('high-risk'));
        await expect(withOrgApprovalFloor('u1', undefined)).resolves.toBe('all');
    });

    it('로컬 실행기(켜져 있음)는 기본값 all 과 비교한다', async () => {
        listMock.mockResolvedValue(floor('high-risk'));
        process.env.TASK_SANDBOX_APPROVAL_POLICY = 'none';
        localBridge.ENABLED = true;
        await expect(withOrgApprovalFloor('u1', undefined, 'local')).resolves.toBe('all');
    });

    it('로컬 실행기가 꺼져 있으면 샌드박스 기본값과 비교한다(resolveExecutorPlan 과 같은 규칙)', async () => {
        listMock.mockResolvedValue(floor('high-risk'));
        process.env.TASK_SANDBOX_APPROVAL_POLICY = 'none';
        await expect(withOrgApprovalFloor('u1', undefined, 'local')).resolves.toBe('high-risk');
    });
});

describe('withOrgApprovalFloor — 조회 실패는 fail-open', () => {
    it('활성 조직 조회가 실패하면 요청 값 그대로(던지지 않는다)', async () => {
        activeOrgForStrict.mockRejectedValue(new Error('db down'));
        await expect(withOrgApprovalFloor('u1', 'none')).resolves.toBe('none');
        await expect(withOrgApprovalFloor('u1', undefined)).resolves.toBeUndefined();
    });

    it('조직 정책 조회가 실패하면 요청 값 그대로', async () => {
        listMock.mockRejectedValue(new Error('db down'));
        await expect(withOrgApprovalFloor('u1', 'high-risk')).resolves.toBe('high-risk');
    });
});
