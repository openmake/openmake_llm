"use client";

/**
 * 자동 위임 안내 — 토글이 아니라 문구를 보고 에이전트 작업으로 보낸 카드의 머리 줄(2026-12-06).
 * "보고서 조사 요청이라 에이전트 작업으로 보냈어요" 한 줄과 "채팅으로 다시 보내기" 버튼.
 * 버튼은 요청만 남기고(store.chatReroute) 취소·전송은 소켓을 가진 Composer 가 한다(lib/agent-task-chat-reroute).
 * 토글로 시작한 작업(autoDelegated 없음)에는 그리지 않는다 — AgentTaskCard 가 고른다.
 */
import { useId } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, Info, LoaderCircle, Undo2 } from "lucide-react";
import { useAppStore, type AgentTaskAutoDelegation } from "@/lib/store";
import { canRerouteToChat, isRerouteBusy } from "@/lib/agent-task-chat-reroute";
import { cn } from "@/lib/utils";

/** 위임 까닭 → 안내 문구 키(chat.agentTask.*) */
const NOTICE_KEY: Readonly<Record<AgentTaskAutoDelegation, string>> = {
  report: "autoDelegatedReport",
  file: "autoDelegatedFile",
  document: "autoDelegatedDocument",
};
/** 실패 까닭 → 문구 키 */
const FAILURE_KEY: Readonly<Record<"cancel" | "send", string>> = {
  cancel: "rerouteCancelFailed",
  send: "rerouteSendFailed",
};

export function AutoDelegationNotice({ taskId, reason, status }: { taskId?: string; reason: AgentTaskAutoDelegation; status: string }) {
  const t = useTranslations("chat.agentTask");
  const noticeId = useId();
  const hintId = useId();
  const reroute = useAppStore((s) => s.chatReroute);
  const isGenerating = useAppStore((s) => s.isGenerating);
  const setChatReroute = useAppStore((s) => s.setChatReroute);
  const mine = reroute && reroute.taskId === taskId ? reroute : null;
  const working = isRerouteBusy(mine);
  // 답변이 흐르는 중이면 보낼 수 없다(sendChat 이 받지 않는다) · 다른 카드의 다시 보내기가 진행 중이면 기다린다
  const blocked = !working && (isGenerating || isRerouteBusy(reroute));
  const showButton = !!taskId && canRerouteToChat(status);
  const failure = mine?.phase === "failed" ? mine.failure ?? "send" : null;

  const request = () => {
    if (!taskId || working || blocked) return;
    setChatReroute({ taskId, phase: "requested" });
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface-2 px-3.5 py-2">
      <p id={noticeId} className="flex min-w-0 flex-1 basis-56 items-start gap-1.5 text-xs leading-relaxed text-fg-2">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
        <span>{t(NOTICE_KEY[reason])}</span>
      </p>
      {showButton && (
        <button
          type="button"
          onClick={request}
          // disabled 대신 aria-disabled — 누른 뒤에도 포커스가 버튼에 남고, 막힌 까닭을 읽어 줄 수 있다
          aria-disabled={working || blocked}
          aria-describedby={isGenerating && !working ? `${noticeId} ${hintId}` : noticeId}
          title={isGenerating && !working ? t("rerouteWaitAnswer") : undefined}
          className={cn(
            "inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium text-fg-2 transition",
            "hover:bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent",
            "aria-disabled:cursor-not-allowed aria-disabled:opacity-60 aria-disabled:hover:bg-surface",
          )}
        >
          {working
            ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
            : <Undo2 className="h-3.5 w-3.5" aria-hidden />}
          {working ? t("rerouting") : t("rerouteToChat")}
        </button>
      )}
      {isGenerating && !working && <span id={hintId} className="sr-only">{t("rerouteWaitAnswer")}</span>}
      {/* 진행은 조용히(polite), 실패는 바로(alert) 알린다 — 보내는 데 성공하면 카드가 사라지고 포커스는 입력창으로 간다 */}
      <span role="status" aria-live="polite" className="sr-only">{working ? t("rerouting") : ""}</span>
      {/* 빨간 글자는 이 배경에서 대비가 4.5:1 에 못 미쳐(작은 글자) 글자는 본문 색, 위험 신호는 아이콘으로 */}
      {failure && (
        <p role="alert" className="flex w-full items-start gap-1.5 text-xs leading-relaxed text-fg">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" aria-hidden />
          <span>{t(FAILURE_KEY[failure])}</span>
        </p>
      )}
    </div>
  );
}
