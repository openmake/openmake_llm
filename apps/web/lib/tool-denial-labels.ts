/**
 * 거절 표지 → "거절됨 · 사유" 문구(chat.toolCards.*) — 채팅 도구 카드와 작업 화면(스텝 줄·채팅 안 작업 카드)이 함께 쓴다.
 *
 * 거절 표지는 서버가 거절한 자리에서 실어 보낸 구조다(결과 글로 되짚지 않는다). 채팅 도구 카드 요약(mcp_tool_result.summary)과
 * 작업 스텝(agent_task_steps.denial · agent_task_progress.step.denial)이 같은 이름을 쓴다 — 둘 중 하나만 실린다:
 * deniedReason(승인을 받지 못한 사유) · deniedPolicy(도구 실행 안에서 정책이 막은 종류).
 */
import { useTranslations } from "next-intl";
import type { ApprovalRejectReason, ToolPolicyDenialKind } from "@openmake/shared-types";

/** 거절 표지 — 도구 카드 요약과 작업 스텝의 같은 이름 칸(어느 쪽도 없으면 거절이 아니다) */
export interface DenialMark {
  deniedReason?: ApprovalRejectReason;
  deniedPolicy?: ToolPolicyDenialKind;
}

/**
 * 거절 사유 → 문구 키(chat.toolCards.*). 무응답(timeout)과 미룸(parked)은 같은 문구 — 모델에게 가는 거절 글과 같은 묶음(prompts/chat-approval).
 * 중단(abort)은 서버가 거절로 보내지 않는다(사유 문구 없음).
 */
export const DENIED_REASON_KEYS: Record<ApprovalRejectReason, string | null> = {
  user: "deniedUser",
  timeout: "deniedTimeout",
  parked: "deniedTimeout",
  unattended: "deniedNoChannel",
  policy_floor: "deniedPolicy",
  abort: null,
};

/** 도구 실행 안 정책 거절의 종류 → 문구 키(chat.toolCards.*) — 서버가 거절한 자리에서 실어 보낸 종류다. */
export const DENIED_POLICY_KEYS: Record<ToolPolicyDenialKind, string> = {
  role: "deniedRole",
  hook: "deniedHook",
  egress: "deniedEgress",
  args: "deniedArgs",
  ssrf: "deniedSsrf",
};

/** PURE: 거절 표지 → 사유 문구 키 — 사유를 모르면(모르는 값·사유 없는 거절) null 이라 "거절됨"만 보인다. */
export function deniedReasonKey(mark: DenialMark): string | null {
  if (mark.deniedReason) return DENIED_REASON_KEYS[mark.deniedReason] ?? null;
  if (mark.deniedPolicy) return DENIED_POLICY_KEYS[mark.deniedPolicy] ?? null;
  return null;
}

/** "거절됨 · 사유"(사유를 모르면 "거절됨") 문구를 만드는 함수 — chat.toolCards 묶음을 읽는다. */
export function useDeniedLabel(): (mark: DenialMark) => string {
  const t = useTranslations("chat.toolCards");
  return (mark) => {
    const key = deniedReasonKey(mark);
    return key ? `${t("denied")} · ${t(key)}` : t("denied");
  };
}
