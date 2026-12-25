/**
 * resolveExecutorPlan — 로컬 실행기의 승인 정책 결정.
 * 회귀 고정: 로컬 실행에서 호출자가 명시한 approvalPolicy 가 'all' 로 덮어써지지 않아야 한다
 * (웹 컴포저 "건너뜀" 이 무시되던 결함, 2026-09-05).
 */
jest.mock('../../../config/local-bridge', () => ({ LOCAL_BRIDGE: { ENABLED: true } }));
jest.mock('../../../config/task-sandbox', () => ({
    getTaskSandboxConfig: () => ({ enabled: false, approvalPolicy: 'high-risk', browserEnabled: true, network: 'restricted' }),
}));
jest.mock('../../local-bridge/remote-executor', () => ({
    RemoteExecutor: jest.fn().mockImplementation(() => ({})),
}));

import { resolveExecutorPlan as plan, type ExecutorPlanInput } from '../executor-select';

/** 실행 루프처럼 로컬 실행기는 늘 내부 전용이다(task-egress) */
const resolveExecutorPlan = (input: Omit<ExecutorPlanInput, 'internalOnly'>, ...rest: [string, string, string?]) =>
    plan({ ...input, internalOnly: input.executor === 'local' }, ...rest);

describe('resolveExecutorPlan — 로컬 실행 승인 정책', () => {
    it('명시한 none 은 그대로 적용된다', () => {
        const plan = resolveExecutorPlan({ executor: 'local', approvalPolicy: 'none' }, 't1', 'u1');
        expect(plan.sandboxCfg.approvalPolicy).toBe('none');
        expect(plan.sandboxCfg.deviceGatesShell).toBe(true);
        expect(plan.remoteExecutor).toBeDefined();
    });

    it('명시한 high-risk 도 그대로 적용된다', () => {
        const plan = resolveExecutorPlan({ executor: 'local', approvalPolicy: 'high-risk' }, 't1', 'u1');
        expect(plan.sandboxCfg.approvalPolicy).toBe('high-risk');
    });

    it('미지정이면 전역 기본값이 아니라 all 로 보수적으로 둔다', () => {
        const plan = resolveExecutorPlan({ executor: 'local' }, 't1', 'u1');
        expect(plan.sandboxCfg.approvalPolicy).toBe('all');
        expect(plan.runtimeEnabled).toBe(true);
    });

    it('샌드박스 실행은 종전대로 — 미지정이면 전역 기본값', () => {
        const plan = resolveExecutorPlan({ executor: 'sandbox' }, 't1', 'u1');
        expect(plan.sandboxCfg.approvalPolicy).toBe('high-risk');
        expect(plan.sandboxCfg.deviceGatesShell).toBeUndefined();
        expect(plan.remoteExecutor).toBeUndefined();
    });
});

describe('resolveExecutorPlan — 이어받은 세그먼트의 worktree 키', () => {
    it('worktreeKey 가 RemoteExecutor 로 전달된다(없으면 undefined — 실행기가 자기 taskId 를 쓴다)', () => {
        const { RemoteExecutor } = jest.requireMock('../../local-bridge/remote-executor') as { RemoteExecutor: jest.Mock };
        RemoteExecutor.mockClear();
        resolveExecutorPlan({ executor: 'local', deviceId: 'd1', folderRel: 'f' }, 'seg2', 'u1', 'root');
        expect(RemoteExecutor).toHaveBeenLastCalledWith('seg2', 'u1', 'd1', 'f', 'root');
        resolveExecutorPlan({ executor: 'local' }, 't1', 'u1');
        expect(RemoteExecutor).toHaveBeenLastCalledWith('t1', 'u1', undefined, undefined, undefined);
    });
});

describe('resolveExecutorPlan — 반출 관문(하네스 P0-2)', () => {
    it('내부 전용인 로컬 실행은 브라우저 설정을 건드리지 않는다', () => {
        expect(plan({ executor: 'local', internalOnly: true }, 't1', 'u1').sandboxCfg).toMatchObject({ internalOnly: true, browserEnabled: true });
    });

    it('내부 전용인 서버 샌드박스는 브라우저를 끄고 명령 망을 없앤다', () => {
        expect(plan({ executor: 'sandbox', internalOnly: true }, 't1', 'u1').sandboxCfg).toMatchObject({ internalOnly: true, browserEnabled: false, network: 'none' });
    });

    it('받은 판정을 따르고 입력으로 다시 판정하지 않는다', () => {
        expect(plan({ executor: 'sandbox', internalOnly: false }, 't1', 'u1').sandboxCfg.internalOnly).toBeUndefined();
    });
});
