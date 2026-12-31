/**
 * 작업 스텝의 거절 표지(2026-12-19) — 도구 호출을 실행하지 않은 까닭을 구조로 남긴다(agent_task_steps.denial, 마이그레이션 234).
 *
 * 어휘는 채팅 도구 카드 요약(ToolCallSummary.deniedReason·deniedPolicy)과 같다 — 둘 중 하나만 실린다:
 * - deniedReason: 승인을 받지 못했다 — 승인 게이트가 사유를 안다(사람의 거절·무응답 만료·승인 창 없음·정책 바닥).
 *   중단(abort)은 거절이 아니라 남기지 않는다(채팅 도구 카드도 알리지 않는다). 주차(parked)는 결과 스텝을 남기지 않는다.
 * - deniedPolicy: 도구 실행 안에서 정책이나 서킷이 막았다 — 거절한 자리가 결과에 실은 표지(MCPToolResult.denial: 디스패처의 역할 게이트·정책 훅·
 *   반출 관문·서킷 차단(circuit — 화면은 "일시 차단"), 보안 실행기의 위험 인자·경로, SSRF 가드) 또는 task 도구 실행부가 아는 거절(정책 훅·
 *   작업 폴더 밖 경로·브라우저 주소 가드). 종류는 마이그레이션 234 머리 주석의 목록보다 늘 수 있다(JSONB — 이 모듈과 ToolPolicyDenialKind 가 기준).
 *
 * - deniedRetryAfterMs: 서킷 차단(deniedPolicy circuit)에만 — 막힌 순간 기준 차단이 풀릴 때까지 남은 시간(ms, 표지의 retryAfterMs).
 *   스텝은 저장돼 나중에 다시 열리므로 화면은 스텝 기록 시각(created_at, 진행 알림은 ts) + 이 값으로 지금 기준 남은 시간을 셈하고,
 *   이미 지났으면 시간 부분을 보이지 않는다. 값의 규칙은 tool-contract/tool-denial 한 곳(서킷·0 이상 정수일 때만).
 *
 * 결과 글(`Error:` 접두·문구)로 되짚지 않는다 — 외부 API 의 401/403·일반 실패·성공에는 남지 않는다.
 * 모델에게 가는 글·스텝 status·저널·서킷 집계·실패 분류는 이 표지와 무관하다(작업 화면과 진행 알림만 읽는다).
 *
 * @module services/agent-task/step-denial
 */
import type { ApprovalRejectReason } from '../task-sandbox/approval-gate';
import type { ServerRefusal } from '../../tool-contract/canonical-tool-name';
import type { ToolPolicyDenial, ToolPolicyDenialKind } from '../../tool-contract/types';
import { denialRetryAfterMs } from '../../tool-contract/tool-denial';

/** 스텝의 거절 표지 — 값 이름은 웹·WS 계약(@openmake/shared-types AgentTaskStepDenial)과 같다. */
export type AgentTaskStepDenial =
    | { deniedReason: Exclude<ApprovalRejectReason, 'unsaved' | 'server_changed' | ServerRefusal['reason']> }
    | { deniedPolicy: ToolPolicyDenialKind; deniedRetryAfterMs?: number };

/**
 * PURE: 승인을 받지 못한 호출의 표지 — 중단·주차, 묻지 못한 오류(ServerRefusal, 저장됐는지 모름), 서버가 바뀌어 닫힌 것은 거절로 남기지 않는다(undefined).
 * 사유가 없는 거절은 사람의 거절(user)이다 — 승인 게이트 호출부(onApprovalRejected)와 같은 기본값.
 */
export function approvalStepDenial(reason: ApprovalRejectReason | undefined): AgentTaskStepDenial | undefined {
    const r = reason ?? 'user';
    return r === 'abort' || r === 'parked' || r === 'unsaved' || r === 'server_changed' || r === 'server_unread' || r === 'server_ambiguous' ? undefined : { deniedReason: r };
}

/** PURE: 정책 거절 표지(MCPToolResult.denial 과 같은 모양) → 스텝 표지. 종류와 서킷의 남은 차단 시간 말고는 옮기지 않는다. */
export function policyStepDenial(denial: ToolPolicyDenial): AgentTaskStepDenial {
    const retryAfterMs = denialRetryAfterMs(denial);
    return retryAfterMs === undefined ? { deniedPolicy: denial.kind } : { deniedPolicy: denial.kind, deniedRetryAfterMs: retryAfterMs };
}
