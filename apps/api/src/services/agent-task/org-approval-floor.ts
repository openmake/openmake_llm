/**
 * 에이전트 작업 승인 정책의 조직 하한(129) — 작업이 시작·재개되는 모든 진입점이 이 함수 하나로 하한을 합친다.
 *
 * 진입점: /execute · /resume(분기 뒤 재개 포함) 라우트, 템플릿 실행, 채팅 위임(delegate_agent_task), 예약, 트리거,
 * 주차 재개(승인 답·기기 대기·모델 대기), 부팅 복구, 장기 실행 후속 세그먼트. 서브에이전트는 부모 실행 계획의 정책을 이어받는다.
 *
 * - 하한은 작업 소유자(userId)의 활성 조직 실효 정책(TOOL_APPROVAL_POLICY_MIN)이다. 조직이 없거나 하한이 없으면 requested 를
 *   그대로 돌려준다(undefined 면 undefined = 실행기 기본값) — 조직 정책이 없으면 어느 경로도 동작이 바뀌지 않는다.
 * - 하한이 있는데 requested 가 없으면, 이 실행이 실제로 쓸 기본값(로컬 실행기 all, 서버 샌드박스 TASK_SANDBOX_APPROVAL_POLICY)과
 *   하한 중 더 엄격한 쪽이다 — 하한이 설치본 기본값보다 느슨하게 만들지 않는다(종전 /execute 는 하한 값을 그대로 써서 기본값
 *   all 이 하한 high-risk 로 풀릴 수 있었다).
 * - 조회 실패는 resolveEffectivePolicy 와 같은 fail-open(글로벌만 = 하한 없음)이다. 조직은 선택 구조라 장애가 작업을 막지 않는다.
 *
 * @module services/agent-task/org-approval-floor
 */
import { LOCAL_BRIDGE } from '../../config/local-bridge';
import { getTaskSandboxConfig, type TaskSandboxApprovalPolicy } from '../../config/task-sandbox';
import { resolveEffectivePolicy, strictestApprovalPolicy } from '../org/effective-policy';
import { executorDefaultApprovalPolicy } from './approval-policy-restore';

export async function withOrgApprovalFloor(
    userId: string,
    requested: TaskSandboxApprovalPolicy | undefined,
    executor?: unknown,
): Promise<TaskSandboxApprovalPolicy | undefined> {
    const { approvalPolicyMin } = await resolveEffectivePolicy(userId);
    if (!approvalPolicyMin) return requested;
    const base = requested ?? executorDefaultApprovalPolicy(executor, {
        localExecutorEnabled: LOCAL_BRIDGE.ENABLED,
        sandboxDefault: getTaskSandboxConfig().approvalPolicy,
    });
    return strictestApprovalPolicy(base, approvalPolicyMin);
}
