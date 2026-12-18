"use client";

/**
 * 브라우저 넘겨받기(Take control) — 작업 상세 옆 카드. 에이전트가 쓰던 바로 그 브라우저(공유 샌드박스 브라우저)를
 * 사용자가 넘겨받아 로그인·CAPTCHA 처럼 사람이 해야 하는 단계를 직접 하고 돌려준다. 돌려주면 에이전트가 그 화면에서 이어 간다.
 * 분기는 `active` 가 아니라 `control` 로 한다 — none·agent(넘겨받기), handing_over(넘겨받는 중), user(넘겨받은 상태).
 * 창(대기·조작·돌려주기)은 browser-takeover-dialog, 질문 카드의 "브라우저 열기"는 browser-handoff-button.
 * 백엔드: routes/agent-task-browser-session.routes.ts
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, MousePointerClick } from "lucide-react";
import type { BrowserSessionStatus } from "@openmake/shared-types";
import { handoffOriginFor, isTakeoverOpenControl, onBrowserSessionChange, sessionControl, type ReleaseNotice } from "@/lib/browser-takeover";
import { ineligibleRecheckDelay } from "@/lib/live-view";
import { useErrorText } from "@/lib/error-text";
import { fetchBrowserSession, requestTakeover, TakeoverDialog } from "./browser-takeover-dialog";

/** 카드 버튼 문구 — 제어 상태별 */
const BUTTON_KEY = { none: "start", agent: "start", handing_over: "reopenHandingOver", user: "reopen" } as const;
/** 카드 안내 문구 — 제어 상태별 */
const HINT_KEY = { none: "hint", agent: "hint", handing_over: "handingOverHint", user: "activeHint" } as const;

export function BrowserTakeover({ taskId, status }: { taskId: string; status?: string }) {
  const t = useTranslations("agentTasks.takeover");
  const errorText = useErrorText();
  // null = 아직 모름. eligible:false 면 이 작업은 넘겨받을 수 없다(카드를 숨긴다)
  const [session, setSession] = useState<BrowserSessionStatus | null>(null);
  const [open, setOpen] = useState(false);
  // 돌려주기는 끝났고 답 저장만 실패한 창 — 제어가 에이전트로 돌아가도(재조회) 다시 보내기 화면을 남긴다
  const [answerPending, setAnswerPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState === "visible");
  // 같은 탭의 다른 진입점(질문 카드)이 넘겨받기 상태를 바꿨다 — 다시 묻는다
  const [changeTick, setChangeTick] = useState(0);

  // 탭이 숨겨진 동안 끊긴 대상 재확인을 탭이 다시 보이면 이어 간다
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  useEffect(() => onBrowserSessionChange((changed) => { if (changed === taskId) setChangeTick((n) => n + 1); }), [taskId]);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // 넘겨받을 수 없는 작업(브라우저 꺼짐·로컬 실행·작업 공간 정리·다른 사용자 작업·끝난 작업)은 200 + eligible:false 로 온다 — 콘솔 오류 없이 숨긴다.
    // 작업 폴더가 아직 없는 진행 중 작업(시작·재개 직후)은 잠시 뒤 다시 묻는다(상태가 바뀌거나 탭이 다시 보여도 다시 묻는다).
    const check = () => {
      fetchBrowserSession(taskId)
        .then((s) => {
          if (!alive) return;
          setSession(s);
          if (s?.eligible !== false) return;
          const delay = ineligibleRecheckDelay({ reason: s.reason, status, visible });
          if (delay !== null) timer = setTimeout(check, delay);
        })
        .catch(() => { if (alive) setSession((prev) => prev ?? { active: false, eligible: false, control: "none", epoch: 0, restored: false }); });
    };
    check();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [taskId, status, visible, changeTick]);

  async function start() {
    setBusy(true);
    setNotice(null);
    try {
      const s = await requestTakeover(taskId);
      if (s) setSession(s);
      if (s && isTakeoverOpenControl(sessionControl(s))) setOpen(true);
      else setNotice(t("startFailed", { error: "" }));
    } catch (e) {
      setNotice(t("startFailed", { error: errorText(e, "") }));
    } finally {
      setBusy(false);
    }
  }

  const onClosed = useCallback((closedWith: ReleaseNotice) => {
    setOpen(false);
    setAnswerPending(false);
    setNotice(t(closedWith));
  }, [t]);
  const onHide = useCallback(() => setOpen(false), []);
  const onAnswerPending = useCallback(() => setAnswerPending(true), []);

  if (!session || session.eligible === false) return null;
  const control = sessionControl(session);
  const opened = isTakeoverOpenControl(control);
  const origin = handoffOriginFor(taskId, session.epoch);
  return (
    <div className="mt-1 rounded-md border border-border bg-surface-2/50 p-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => (opened ? setOpen(true) : void start())}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-fg-2 transition hover:bg-surface-3 hover:text-fg disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MousePointerClick className="h-3.5 w-3.5" />}
          {t(BUTTON_KEY[control])}
        </button>
        <p role="status" className="text-[11px] text-fg-2">{notice ?? t(HINT_KEY[control])}</p>
      </div>
      {open && (opened || answerPending) && (
        <TakeoverDialog taskId={taskId} initial={session} approvalId={origin?.approvalId} question={origin?.question}
          onClosed={onClosed} onHide={onHide} onAnswerPending={onAnswerPending} />
      )}
    </div>
  );
}
