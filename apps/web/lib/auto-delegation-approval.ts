/**
 * 자동 위임(작성창 submit 이 문구를 보고 에이전트 작업으로 보내는 두 경로 — 첨부 파일 가공·조사형 보고서)의 승인 정책.
 *
 * - 작성창 "승인:"을 사용자가 직접 골랐으면 그 값을 그대로 쓴다(all→all, high-risk→high-risk, none→none).
 * - 고른 적이 없으면 종전대로 high-risk(none 이면 none). 작성창 기본값 all 은 사용자가 고른 것이 아니고 저장되지도 않는다 —
 *   자동 위임은 에이전트 토글이 꺼진 채 일어나 화면에 승인 모드가 보이지 않으므로, 기본값 all 로 보내면 고른 적 없는 사용자의
 *   위임 작업이 첫 파일 읽기부터 승인 대기로 멈춘다(#332 가 high-risk 로 정한 까닭).
 */
export type AgentApprovalMode = "all" | "high-risk" | "none";

/** 승인 모드를 고른 적 없을 때 자동 위임의 정책 — 파일 읽기·쓰기는 자동, bash/python·파일 삭제만 승인 */
export const AUTO_DELEGATION_DEFAULT_APPROVAL: AgentApprovalMode = "high-risk";

export function autoDelegationApprovalPolicy(mode: AgentApprovalMode, chosen: boolean): AgentApprovalMode {
  if (chosen) return mode;
  return mode === "none" ? "none" : AUTO_DELEGATION_DEFAULT_APPROVAL;
}
