"use client";

/**
 * 브라우저 넘겨받기 창 — 공유 샌드박스 브라우저 1단계(에이전트와 사용자가 작업의 브라우저 하나를 함께 쓴다).
 *
 * 제어는 `handing_over`(에이전트가 하던 동작을 마치는 중) → `user`(사용자 조작) → 돌려주기로 옮겨 간다.
 * 분기는 `active` 가 아니라 `control` 로 한다. 모든 요청에 지금 세대(`epoch`)를 싣고, 409 면 상태를 다시 묻는다.
 *   - 대기: 1초마다 상태를 묻는다. 취소(= 대기 중 돌려주기)는 언제나, 20초가 지나면 "중단하고 다시 열기"(확인창 뒤 force).
 *   - 조작: 질문 카드에서 열었으면 "완료하고 돌려주기"(답 칸은 선택 — 비우면 로케일 기본 문장)·"돌려주기", 아니면 "돌려주기".
 *   - 답변만 실패하면 "반환 완료, 답변 미완료"와 다시 보내기(같은 세대·같은 답 — 서버는 답변만 처리한다).
 * 백엔드: routes/agent-task-browser-session.routes.ts · 계약 @openmake/shared-types browser-session
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, CheckCheck, Loader2, RotateCcw, Undo2 } from "lucide-react";
import type { BrowserReleaseResult, BrowserSessionStatus, BrowserTakeoverResult } from "@openmake/shared-types";
import { useFocusTrap } from "@/components/ui/primitives";
import { ApiClient, ApiError } from "@/lib/api-client";
import {
  announceBrowserSessionChange, browserSessionPath, forgetHandoffOrigin, handoffAnswerText, isTakeoverOpenControl,
  releaseOutcome, sessionControl, type ReleaseNotice, type ReleaseOutcome,
} from "@/lib/browser-takeover";
import { confirmDialog } from "@/lib/confirm-dialog";
import { BROWSER_HANDOVER_FORCE_AFTER_MS, BROWSER_HANDOVER_POLL_MS, HITL_ANSWER_MAX_CHARS } from "@/lib/constants/ui-limits";
import { useErrorText } from "@/lib/error-text";
import { TakeoverScreen, takeoverButtonClass, takeoverFieldClass, type TakeoverScreenHandle } from "./browser-takeover-screen";

/** 넘겨받기를 시작한다(멱등) — 201 control `user` 또는 202 control `handing_over`. 세션이 없으면 서버가 새로 연다. */
export async function requestTakeover(taskId: string, body: { force?: boolean; epoch?: number } = {}): Promise<BrowserTakeoverResult | null> {
  const r = await ApiClient.post<{ data: BrowserTakeoverResult }>(browserSessionPath(taskId), body);
  return r?.data ?? null;
}

/** 지금 상태를 묻는다. */
export async function fetchBrowserSession(taskId: string): Promise<BrowserSessionStatus | null> {
  const r = await ApiClient.get<{ data: BrowserSessionStatus }>(browserSessionPath(taskId), { redirectOnUnauthorized: false });
  return r?.data ?? null;
}

type ReleaseBody = { epoch: number; approvalId?: string; text?: string };
type Busy = null | "release" | "complete" | "cancel" | "force" | "resend";

const primaryButtonClass = "inline-flex shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-50";

export interface TakeoverDialogProps {
  taskId: string;
  /** 넘겨받기 시작·상태 조회 결과 — control 이 handing_over 또는 user */
  initial: BrowserSessionStatus;
  /** 질문 카드에서 열었으면 그 질문 — "완료하고 돌려주기"는 이 질문에만 답한다 */
  approvalId?: string;
  question?: string;
  /** 창을 닫는다 — 돌려줬거나 세션이 끝났다. notice 는 남길 안내 */
  onClosed: (notice: ReleaseNotice) => void;
  /** 숨기기 — 세션은 그대로 둔다(다시 열 수 있다) */
  onHide: () => void;
  /**
   * 반환은 끝났고 답 저장만 실패했다 — 제어가 에이전트로 돌아가도 다시 보내기 화면을 지우지 않도록 부모가 창을 남겨 둔다.
   * 상태가 바뀌었다고 알리기(재조회) 전에 부른다. 창을 닫으면(onClosed) 끝난다
   */
  onAnswerPending?: () => void;
}

export function TakeoverDialog({ taskId, initial, approvalId, question, onClosed, onHide, onAnswerPending }: TakeoverDialogProps) {
  const t = useTranslations("agentTasks.takeover");
  const errorText = useErrorText();
  const [control, setControl] = useState<"handing_over" | "user">(sessionControl(initial) === "user" ? "user" : "handing_over");
  const [epoch, setEpoch] = useState(initial.epoch);
  const [restored, setRestored] = useState(initial.restored);
  // 반환은 끝났고 답 저장만 실패한 요청 — 다시 보내기는 이것을 그대로 보낸다
  const [failedAnswer, setFailedAnswer] = useState<ReleaseBody | null>(null);
  const [forceReady, setForceReady] = useState(false);
  const [busy, setBusyState] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  // 요청 중에는 폴링 결과로 창을 닫지 않는다(돌려주기와 겹친 조회가 "세션이 끝났어요"로 잘못 닫던 경합)
  const busyRef = useRef<Busy>(null);
  const screenHandle = useRef<TakeoverScreenHandle>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const setBusy = (next: Busy) => { busyRef.current = next; if (alive.current) setBusyState(next); };
  // 부모 콜백은 ref 로 — 부모가 다시 그릴 때마다 대기 폴링·20초 타이머가 처음부터 다시 돌지 않게
  const onClosedRef = useRef(onClosed);
  const onHideRef = useRef(onHide);
  const onAnswerPendingRef = useRef(onAnswerPending);
  useEffect(() => {
    onClosedRef.current = onClosed;
    onHideRef.current = onHide;
    onAnswerPendingRef.current = onAnswerPending;
  }, [onClosed, onHide, onAnswerPending]);

  const close = useCallback((notice: ReleaseNotice) => {
    forgetHandoffOrigin(taskId);
    announceBrowserSessionChange(taskId);
    onClosedRef.current(notice);
  }, [taskId]);

  /** 상태를 반영한다 — 넘겨받기가 끝났으면 창을 닫고 false. */
  const apply = useCallback((s: BrowserSessionStatus | null, endedNotice: ReleaseNotice): boolean => {
    const next = sessionControl(s);
    if (!s || s.eligible === false || !isTakeoverOpenControl(next)) { close(endedNotice); return false; }
    setControl(next);
    setEpoch(s.epoch);
    setRestored(!!s.restored);
    return true;
  }, [close]);

  /** 상태를 다시 묻는다(409·제어 어긋남). 창이 열려 있으면 true — 일시 오류는 다음 폴링이 다시 묻는다. */
  const resync = useCallback(async (endedNotice: ReleaseNotice = "ended"): Promise<boolean> => {
    try {
      const s = await fetchBrowserSession(taskId);
      return alive.current ? apply(s, endedNotice) : false;
    } catch {
      return true;
    }
  }, [taskId, apply]);

  const onScreenLost = useCallback(() => { if (!busyRef.current) void resync(); }, [resync]);

  // 인계 대기 — 1초마다 묻고, 상한이 지나면 "중단하고 다시 열기"를 보인다
  useEffect(() => {
    if (control !== "handing_over" || failedAnswer) return;
    const force = setTimeout(() => setForceReady(true), BROWSER_HANDOVER_FORCE_AFTER_MS);
    const poll = setInterval(() => { if (!busyRef.current) void resync(); }, BROWSER_HANDOVER_POLL_MS);
    return () => { clearTimeout(force); clearInterval(poll); setForceReady(false); };
  }, [control, failedAnswer, resync]);

  async function release(body: ReleaseBody, kind: Exclude<Busy, null | "force">) {
    setBusy(kind);
    setError(null);
    try {
      // 조작 화면의 줄에 남은 입력(마지막에 친 글자)이 끝난 뒤에 돌려준다. 대기 중 취소·다시 보내기는 화면이 없어 바로 간다
      const flushed = (kind === "release" || kind === "complete") ? await screenHandle.current?.flush() : undefined;
      if (!alive.current) return;
      if (flushed === "failed") { setError(t("releaseHeld")); return; }
      if (flushed === "conflict" || flushed === "dropped") {
        // 제어·세대가 바뀌어 입력이 버려졌다 — 돌려주지 않고 지금 상태를 따른다
        if (await resync(body.approvalId ? "notAnswered" : "ended")) setError(t("stateChanged"));
        return;
      }
      const r = await ApiClient.post<{ data: BrowserReleaseResult }>(`${browserSessionPath(taskId)}/release`, body);
      if (!alive.current) return;
      const outcome: ReleaseOutcome = r?.data
        ? releaseOutcome(r.data, { cancelling: kind === "cancel", answering: !!body.approvalId })
        : { kind: "closed", notice: "ended" };
      if (outcome.kind === "answerFailed") {
        setFailedAnswer(body);
        // 부모가 재조회해 에이전트 제어를 보더라도 다시 보내기 화면을 남기게 먼저 알린다
        onAnswerPendingRef.current?.();
        announceBrowserSessionChange(taskId);
        return;
      }
      close(outcome.notice);
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof ApiError && e.status === 409) {
        // 세대가 다르다 — 상태를 다시 묻는다. 세션이 이미 끝났으면 답을 보내지 못했다고 알린다
        if (await resync(body.approvalId ? "notAnswered" : "ended")) setError(t("stateChanged"));
        return;
      }
      setError(t(kind === "cancel" ? "cancelFailed" : "releaseFailed", { error: errorText(e, "") }));
    } finally {
      setBusy(null);
    }
  }

  async function forceReopen() {
    const confirmed = await confirmDialog({
      title: t("forceConfirmTitle"), message: t("forceConfirmBody"), confirmLabel: t("forceReopen"), tone: "danger",
    });
    if (!confirmed || !alive.current) return;
    setBusy("force");
    setError(null);
    try {
      const s = await requestTakeover(taskId, { force: true, epoch });
      if (alive.current) apply(s, "ended");
      announceBrowserSessionChange(taskId);
    } catch (e) {
      if (!alive.current) return;
      // 이미 넘겨받았거나 세대가 지났다 — 지금 상태를 따른다
      if (e instanceof ApiError && e.status === 409) { await resync(); return; }
      setError(t("forceFailed", { error: errorText(e, "") }));
    } finally {
      setBusy(null);
    }
  }

  const hide = useCallback(() => {
    announceBrowserSessionChange(taskId);
    onHideRef.current();
  }, [taskId]);
  const onEscape = useCallback(() => {
    // 답변 미완료 창을 숨기면 다시 열 길이 없다 — 닫기와 같다
    if (failedAnswer) close("notAnswered");
    else hide();
  }, [failedAnswer, close, hide]);
  const panelRef = useFocusTrap<HTMLDivElement>(true, onEscape);

  const controlling = control === "user" && !failedAnswer;
  const spinner = <Loader2 className="h-3.5 w-3.5 animate-spin" />;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/60 p-3 lg:p-6" role="presentation">
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("title")}
        data-takeover-phase={failedAnswer ? "answer_failed" : control}
        className={controlling
          ? "mx-auto flex min-h-0 w-full max-w-[1320px] flex-1 flex-col gap-2 rounded-lg border border-border bg-surface p-3 shadow-3 outline-none"
          : "m-auto flex w-full max-w-md flex-col gap-3 rounded-lg border border-border bg-surface p-4 shadow-3 outline-none"}
      >
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-semibold text-fg">{t("title")}</p>
          {controlling && <p className="min-w-0 flex-1 truncate text-[11px] text-fg-2">{t("notice")}</p>}
          {!failedAnswer && <button type="button" onClick={hide} className={`${takeoverButtonClass} ml-auto`}>{t("hide")}</button>}
        </div>

        {failedAnswer ? (
          <div role="alert" className="space-y-2">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-fg">
              <AlertTriangle className="h-4 w-4 shrink-0 text-warn" aria-hidden />
              {t("answerFailedTitle")}
            </p>
            <p className="text-sm text-fg-2">{t("answerFailedBody")}</p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              <button type="button" disabled={busy !== null} onClick={() => void release(failedAnswer, "resend")} className={primaryButtonClass}>
                {busy === "resend" ? spinner : <RotateCcw className="h-3.5 w-3.5" />}
                {t("resend")}
              </button>
              <button type="button" disabled={busy !== null} onClick={() => close("notAnswered")} className={takeoverButtonClass}>{t("close")}</button>
            </div>
          </div>
        ) : control === "handing_over" ? (
          <div role="status" className="space-y-2">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-fg">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" aria-hidden />
              {t("handingOverTitle")}
            </p>
            <p className="text-sm text-fg-2">{t("handingOverBody")}</p>
            {forceReady && <p className="text-sm text-fg-2">{t("forceHint")}</p>}
            <div className="flex flex-wrap gap-1.5 pt-1">
              <button type="button" disabled={busy !== null} onClick={() => void release({ epoch }, "cancel")} className={takeoverButtonClass}>
                {busy === "cancel" ? spinner : t("cancel")}
              </button>
              {forceReady && (
                <button type="button" disabled={busy !== null} onClick={() => void forceReopen()} className={primaryButtonClass}>
                  {busy === "force" ? spinner : <RotateCcw className="h-3.5 w-3.5" />}
                  {t("forceReopen")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {restored && (
              <p role="status" className="flex items-start gap-1.5 rounded-md border border-border bg-warn-soft px-2.5 py-2 text-xs text-fg">
                <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden />
                {t("restored")}
              </p>
            )}
            <TakeoverScreen taskId={taskId} epoch={epoch} paused={busy !== null} onLost={onScreenLost} handle={screenHandle} />
            <div className="flex flex-col gap-1.5 border-t border-border pt-2" data-takeover-release="">
              {approvalId && question && (
                <p className="line-clamp-2 break-words text-xs text-fg-2"><span className="font-medium text-fg">{t("questionLabel")}</span> {question}</p>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                {approvalId ? (
                  <input
                    value={answer}
                    onChange={(e) => setAnswer(e.target.value)}
                    placeholder={t("answerPlaceholder", { text: t("defaultAnswer") })}
                    aria-label={t("answerLabel")}
                    maxLength={HITL_ANSWER_MAX_CHARS}
                    className={takeoverFieldClass}
                  />
                ) : (
                  <p className="min-w-0 flex-1 text-[11px] text-fg-2">{t("recordNotice")}</p>
                )}
                {approvalId && (
                  <button type="button" disabled={busy !== null}
                    onClick={() => void release({ epoch, approvalId, text: handoffAnswerText(answer, t("defaultAnswer")) }, "complete")}
                    className={primaryButtonClass}>
                    {busy === "complete" ? spinner : <CheckCheck className="h-3.5 w-3.5" />}
                    {t("complete")}
                  </button>
                )}
                <button type="button" disabled={busy !== null} onClick={() => void release({ epoch }, "release")}
                  className={approvalId ? `inline-flex items-center gap-1.5 ${takeoverButtonClass}` : primaryButtonClass}>
                  {busy === "release" ? spinner : <Undo2 className="h-3.5 w-3.5" />}
                  {t("release")}
                </button>
              </div>
              {approvalId && <p className="text-[11px] text-fg-2">{t("recordNotice")}</p>}
            </div>
          </>
        )}
        {error && <p role="alert" className="text-[11px] text-danger">{error}</p>}
      </div>
    </div>
  );
}
