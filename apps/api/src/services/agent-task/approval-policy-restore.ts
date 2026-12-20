/**
 * 승인 정책의 저장·복원 — 주차(승인 대기·기기 대기)에서 재개된 작업이 처음의 승인 정책을 잃지 않게 한다.
 *
 * 재개 경로(hitl-park 의 resumeParkedTask 등)는 요청 본문 없이 DB 행만으로 실행 입력을 다시 만든다. 정책을 행에
 * 남기지 않으면 로컬 실행은 기본값 'all' 로 돌아가, "건너뜀"으로 시작한 작업이 재개 뒤 읽기까지 다시 물었다(2026-10-05 실측).
 * 재개 진입점은 저장값에 조직 하한을 다시 건다(org-approval-floor) — 하한이 올린 값은 행에도 남겨 화면이 실제로 도는 정책을 보인다.
 *
 * @module services/agent-task/approval-policy-restore
 */
import { getPool, getUnifiedDatabase } from '../../data/models/unified-database';
import { AgentTaskParkRepository } from '../../data/repositories/agent-task-park-repository';
import { APPROVAL_POLICY_STRICTNESS } from '../../config/org-policy-registry';
import { LOCAL_BRIDGE } from '../../config/local-bridge';
import { getTaskSandboxConfig } from '../../config/task-sandbox';
import type { AgentTaskRunInput } from './types';

type ApprovalPolicy = NonNullable<AgentTaskRunInput['approvalPolicy']>;
const POLICIES: readonly string[] = ['all', 'high-risk', 'none'] satisfies readonly ApprovalPolicy[];

type PolicyInput = { approvalPolicy?: ApprovalPolicy; resume?: unknown };

/** 재개 때 비교할 행의 지금 정책 — 저장값과, 저장값이 없을 때 그 작업이 실제로 쓰는 실행기 기본값. */
export interface PersistedPolicyBasis { stored: unknown; executorDefault: ApprovalPolicy }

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

/**
 * PURE: 행에 저장할 정책 — undefined 면 쓰지 않는다, null 이면 비운다(지정 없음 = 실행기 기본값).
 * - 처음 시작(재개 아님)은 이 실행의 정책 그대로 — 정하지 않았으면 비운다. 처음부터 다시 시작하는 복구(주차 재개·부팅 복구)가
 *   저장값으로 도므로, 정책 없이 다시 실행한 작업에 이전 실행의 값이 남아 있으면 복구가 그 값으로 돌았다(화면도 그 값을 보였다).
 * - 재개는 처음 값을 덮지 않는다. 단, 재개 진입점이 건 조직 하한(withOrgApprovalFloor)이 저장값(없으면 실행기 기본값)보다 엄격하게
 *   올렸으면 그 값을 남긴다 — 화면(displayedApprovalPolicy)이 실제로 도는 정책을 보이고, 다음 재개도 그 값에서 시작한다.
 *   하한이 없으면 재개 진입점은 저장값을 그대로 넘기므로(엄격해지지 않는다) 아무것도 쓰지 않는다 — 종전과 같다.
 *   하한이 실행기 기본값보다 느슨해 기본값으로 도는 경우도 쓰지 않는다(저장값이 없던 작업은 그대로 비어 기본값을 따른다).
 */
export function policyToPersist(input: PolicyInput, basis?: PersistedPolicyBasis): ApprovalPolicy | null | undefined {
    if (!input.resume) return input.approvalPolicy ?? null;
    if (!input.approvalPolicy || !basis) return undefined;
    const before = storedApprovalPolicy(basis.stored) ?? basis.executorDefault;
    return APPROVAL_POLICY_STRICTNESS[input.approvalPolicy] > APPROVAL_POLICY_STRICTNESS[before] ? input.approvalPolicy : undefined;
}

/**
 * PURE: 작업 화면에 보일 승인 정책(시안 v2 AG3, 2026-12-13) — 응답의 approval_policy(저장값)는 그대로 두고 따로 싣는다.
 * 저장값이 있으면 그것. 없으면 정책을 지정하지 않고 시작해 실행기 기본값으로 돈 작업이다 — 로컬 실행기면 'all', 서버 샌드박스면
 * 운영 기본값(TASK_SANDBOX_APPROVAL_POLICY)이다(resolveExecutorPlan 과 같은 규칙).
 * 단, 이번 실행이 실제로 시작된 작업(progress > 0 — 디스패치 때 정책을 남긴 뒤 진행률을 올린다)에만 기본값을 보인다. 생성만 한
 * 작업은 요청 정책을 아직 모르고, 대기열 작업도 같이 비워 둔다(틀린 값을 보이지 않는다).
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

/**
 * 실행의 승인 정책을 행에 남긴다 — 저장은 이 함수 하나이고, 부르는 곳은 실행 디스패치(task-queue dispatchAgentTask) 하나다:
 * 대기열에 넣는 시점에 남겨야 재시작으로 대기열이 사라져도 부팅 복구가 같은 정책으로 돈다(종전엔 실행 시작 때 남겨 대기 중 증발분은
 * 요청 정책을 잃었다). 처음 시작이면 요청 정책을(없으면 비운다), 재개면 조직 하한이 올렸을 때만 남긴다({@link policyToPersist}).
 * 재개의 비교 기준은 행을 다시 읽어 얻는다(재개에 정책이 실려 올 때만). 조회·저장 실패는 실행을 막지 않는다 — 재개 때 기본값으로
 * 돌아가거나 화면이 저장값을 보일 뿐이다.
 */
export async function persistApprovalPolicy(taskId: string, input: PolicyInput): Promise<void> {
    try {
        const basis = input.resume && input.approvalPolicy ? await persistedPolicyBasis(taskId) : undefined;
        const policy = policyToPersist(input, basis);
        if (policy === undefined) return;
        await new AgentTaskParkRepository(getPool()).setApprovalPolicy(taskId, policy);
    } catch { /* 위 주석 — 저장 실패는 실행을 막지 않는다 */ }
}

/** 행의 지금 정책 — 행이 없으면 undefined(쓰지 않는다). 기본값은 읽는 시점의 설정(resolveExecutorPlan·화면과 같은 규칙). */
async function persistedPolicyBasis(taskId: string): Promise<PersistedPolicyBasis | undefined> {
    const row = await getUnifiedDatabase().getAgentTask(taskId);
    if (!row) return undefined;
    return {
        stored: row.approval_policy,
        executorDefault: executorDefaultApprovalPolicy(row.executor, {
            localExecutorEnabled: LOCAL_BRIDGE.ENABLED,
            sandboxDefault: getTaskSandboxConfig().approvalPolicy,
        }),
    };
}
