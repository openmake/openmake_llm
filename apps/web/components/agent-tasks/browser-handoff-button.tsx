"use client";

/**
 * 질문 카드의 "브라우저 열기" — 에이전트가 `ask_human` 에 `handoff:'browser'` 를 실어 브라우저에서 직접 해 달라고 물었을 때
 * (작업 상세의 단계 안 승인·승인함). 누르면 그 작업의 브라우저를 넘겨받고(멱등) 창을 연다.
 * 이 버튼으로 연 창만 "완료하고 돌려주기"로 그 질문에 답한다 — 답은 화면이 연 그 질문에만 보낸다(설계 D4).
 * 창을 숨겼다가 작업 상세 옆 카드로 다시 열어도 같은 세대면 질문이 이어지도록 기억해 둔다.
 */
import { useCallback, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, MousePointerClick } from "lucide-react";
import type { BrowserSessionStatus } from "@openmake/shared-types";
import { Button } from "@/components/ui/primitives";
import { announceBrowserSessionChange, isTakeoverOpenControl, rememberHandoffOrigin, sessionControl, type ReleaseNotice } from "@/lib/browser-takeover";
import { useErrorText } from "@/lib/error-text";
import { notify } from "@/lib/toast";
import { requestTakeover, TakeoverDialog } from "./browser-takeover-dialog";

/** 닫힐 때 알림 색 — 답하지 못한 경우는 사용자가 할 일이 남았다 */
const NOTICE_TONE: Readonly<Record<ReleaseNotice, "success" | "info" | "error">> = {
  answered: "success",
  released: "success",
  cancelled: "info",
  alreadyAnswered: "info",
  expired: "error",
  notAnswered: "error",
  ended: "info",
};

export function BrowserHandoffButton({ taskId, approvalId, question, disabled, onDone }: {
  taskId: string;
  approvalId: string;
  /** 창의 돌려주기 줄에 보일 질문 글(요약) */
  question?: string;
  disabled?: boolean;
  /** 창이 닫힌 뒤 — 부모가 승인 목록을 서버 상태로 다시 읽는다 */
  onDone?: () => void;
}) {
  const t = useTranslations("agentTasks.takeover");
  const errorText = useErrorText();
  const [session, setSession] = useState<BrowserSessionStatus | null>(null);
  const [busy, setBusy] = useState(false);

  async function open() {
    setBusy(true);
    try {
      const s = await requestTakeover(taskId);
      if (s && isTakeoverOpenControl(sessionControl(s))) {
        rememberHandoffOrigin(taskId, { approvalId, epoch: s.epoch, question });
        setSession(s);
      } else {
        notify({ tone: "error", message: t("startFailed", { error: "" }) });
      }
    } catch (e) {
      notify({ tone: "error", message: t("startFailed", { error: errorText(e, "") }) });
    } finally {
      setBusy(false);
      announceBrowserSessionChange(taskId);
    }
  }

  const onClosed = useCallback((notice: ReleaseNotice) => {
    setSession(null);
    notify({ tone: NOTICE_TONE[notice], message: t(notice) });
    onDone?.();
  }, [t, onDone]);
  const onHide = useCallback(() => setSession(null), []);

  return (
    <>
      <Button size="sm" variant="outline" disabled={disabled || busy} onClick={() => void open()} data-browser-handoff="">
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MousePointerClick className="h-3.5 w-3.5" />}
        {t("openBrowser")}
      </Button>
      {session && (
        <TakeoverDialog taskId={taskId} initial={session} approvalId={approvalId} question={question} onClosed={onClosed} onHide={onHide} />
      )}
    </>
  );
}
