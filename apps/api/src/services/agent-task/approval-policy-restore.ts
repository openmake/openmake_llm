/**
 * 승인 정책의 저장·복원 — 주차(승인 대기·기기 대기)에서 재개된 작업이 처음의 승인 정책을 잃지 않게 한다.
 *
 * 재개 경로(hitl-park 의 resumeParkedTask 등)는 요청 본문 없이 DB 행만으로 실행 입력을 다시 만든다. 정책을 행에
 * 남기지 않으면 로컬 실행은 기본값 'all' 로 돌아가, "건너뜀"으로 시작한 작업이 재개 뒤 읽기까지 다시 물었다(2026-10-05 실측).
 *
 * @module services/agent-task/approval-policy-restore
 */
import { getPool } from '../../data/models/unified-database';
import { AgentTaskParkRepository } from '../../data/repositories/agent-task-park-repository';
import type { AgentTaskRunInput } from './types';

type ApprovalPolicy = NonNullable<AgentTaskRunInput['approvalPolicy']>;
const POLICIES: readonly string[] = ['all', 'high-risk', 'none'] satisfies readonly ApprovalPolicy[];

type PolicyInput = { approvalPolicy?: ApprovalPolicy; resume?: unknown };

/** PURE: 행에 남은 정책 원값 — 알려진 값만, 그 밖(NULL·옛 값)은 undefined. */
export function storedApprovalPolicy(stored: unknown): ApprovalPolicy | undefined {
    return typeof stored === 'string' && POLICIES.includes(stored) ? (stored as ApprovalPolicy) : undefined;
}

/**
 * PURE: 정책을 정하지 않은 실행이 실제로 쓰는 기본값 — 로컬 실행기(켜져 있을 때)면 'all', 서버 샌드박스면 운영 기본값
 * (TASK_SANDBOX_APPROVAL_POLICY). resolveExecutorPlan 과 같은 규칙.
 */
export function executorDefaultApprovalPolicy(
    executor: unknown,
    defaults: { localExecutorEnabled: boolean; sandboxDefault: ApprovalPolicy },
): ApprovalPolicy {
    return executor === 'local' && defaults.localExecutorEnabled ? 'all' : defaults.sandboxDefault;
}

/** PURE: 이번 실행에 쓸 정책 — 요청 값이 먼저, 재개면 저장값, 그 밖에는 정하지 않는다(실행기 기본값). */
export function effectiveApprovalPolicy(input: PolicyInput, stored: string | null | undefined): ApprovalPolicy | undefined {
    if (input.approvalPolicy) return input.approvalPolicy;
    return input.resume ? storedApprovalPolicy(stored) : undefined;
}

/** PURE: 행에 저장할 정책 — 처음 시작하면서 정책을 지정했을 때만. 재개는 처음 값을 덮지 않는다. */
export function policyToPersist(input: PolicyInput): ApprovalPolicy | null {
    return !input.resume && input.approvalPolicy ? input.approvalPolicy : null;
}

/**
 * PURE: 작업 화면에 보일 승인 정책(시안 v2 AG3, 2026-12-13) — 응답의 approval_policy(저장값)는 그대로 두고 따로 싣는다.
 * 저장값이 있으면 그것. 없으면 정책을 지정하지 않고 시작해 실행기 기본값으로 돈 작업이다 — 로컬 실행기면 'all', 서버 샌드박스면
 * 운영 기본값(TASK_SANDBOX_APPROVAL_POLICY)이다(resolveExecutorPlan 과 같은 규칙).
 * 단, 이번 실행이 실제로 시작된 작업(progress > 0 — 시작 때 정책을 남긴 뒤 진행률을 올린다)에만 기본값을 보인다. 생성만 했거나
 * 대기열에 있는 작업은 요청 정책을 아직 남기기 전일 수 있어 비워 둔다(틀린 값을 보이지 않는다).
 * 기본값은 읽는 시점의 설정이다 — 그 사이 운영 설정을 바꿨다면 실행 당시와 다를 수 있다.
 */
export function displayedApprovalPolicy(
    task: { approval_policy?: unknown; executor?: unknown; progress?: unknown },
    defaults: { localExecutorEnabled: boolean; sandboxDefault: ApprovalPolicy },
): ApprovalPolicy | undefined {
    const stored = storedApprovalPolicy(task.approval_policy);
    if (stored) return stored;
    if (!(Number(task.progress) > 0)) return undefined;
    return executorDefaultApprovalPolicy(task.executor, defaults);
}

/** 처음 시작이면 정책을 행에 남긴다. 저장 실패는 실행을 막지 않는다 — 재개 때 기본값으로 돌아갈 뿐이다. */
export async function persistApprovalPolicy(taskId: string, input: PolicyInput): Promise<void> {
    const policy = policyToPersist(input);
    if (!policy) return;
    await new AgentTaskParkRepository(getPool()).setApprovalPolicy(taskId, policy).catch(() => undefined);
}
