"use client";

/**
 * 후보 결정 — 판정·승인·거부, 승인 뒤에는 넓히기·좁히기·강등, 멈춘 것은 재개. 무엇을 할 수 있는지는 서버의 `actions` 만 따른다.
 * `actions` 가 없는 응답이면 모두 꺼 둔다(모르는 상태에서 승인하지 않는다).
 */
import type { Dispatch, SetStateAction } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { CLIENT_TIMING } from "@/lib/config";
import { isRsiConflict, RsiAdminApi, rsiKeys, type RsiAction, type RsiActionState, type RsiCandidateDetail } from "@/lib/rsi-admin";
import { notify } from "@/lib/toast";
import { DecideButton, DecidingNote, useRereadWhileDeciding } from "./deciding";
import { candidateHref } from "./candidate-queue";
import { LeakCheck, PauseFacts } from "./review-parts";
import { ReasonDialog, ReasonList, useRefusalText, useRsiFormat } from "./rsi-ui";

const BEFORE_APPROVAL: readonly RsiAction[] = ["critique", "approve", "remeasure", "reject", "judge"];
const AFTER_APPROVAL: readonly RsiAction[] = ["resume", "advance", "rollback", "demote"];
/** 되돌릴 수 없거나 적용을 멈추는 일 */
const DANGER: readonly RsiAction[] = ["reject", "demote"];
/** 비평 모델을 부를 수 있어 답이 1분까지 걸리는 결정 */
const CRITIQUES: readonly RsiAction[] = ["critique", "judge"];
/** 본 내용의 지문을 받지 못했다 — 서버의 코드가 아니라 화면이 막는 까닭이다 */
const NO_REVIEW_HASH = "no_review_hash";
/** 관리자가 먼저 할 일이 있는 까닭 — 눈에 띄게 적는다 */
const NEEDS_STEP: readonly (string | null)[] = ["judgment_outdated", "not_critiqued", "critique_rejected", "no_critic_model", "own_candidate", "writer_deleted", "paused", "kill_switch", NO_REVIEW_HASH];
/** 이 단계부터는 참여하지 않은 사용자에게도 실린다 */
const EVERYONE_STEPS: readonly string[] = ["canary:all", "active"];

/** 연 순간의 동작과 상세 — 뒤에서 다시 읽혀도 창에 보인 글과 보내는 지문이 어긋나지 않는다. 그사이 바뀌었으면 서버가 409 로 막는다 */
export interface Asking { action: RsiAction; to: string | null; seen: RsiCandidateDetail }

export function CandidateActions({ detail, next, asking, onAsk, conflict, onConflict }: {
  detail: RsiCandidateDetail;
  /** 이 후보를 닫고 다시 재는 새 후보 — 결정할 것은 그쪽에 있다 */
  next: string | null;
  asking: Asking | null;
  onAsk: Dispatch<SetStateAction<Asking | null>>;
  /** 그사이 상태가 바뀌어 하지 못한 까닭 */
  conflict: string | null;
  onConflict: (message: string | null) => void;
}) {
  const { t, label } = useRsiFormat();
  const refusal = useRefusalText();
  const client = useQueryClient();
  const { actions } = detail;
  const target = `candidate:${detail.candidate.id}` as const;
  useRereadWhileDeciding(asking !== null);
  const stateOf = (action: RsiAction): RsiActionState => {
    const state = actions?.[action] ?? { allowed: false, blocked_by: null };
    // 승인은 본 내용의 지문에 묶인다 — 없으면 보내 봐야 400 이다
    return action === "approve" && state.allowed && !detail.candidate.review_hash ? { allowed: false, blocked_by: NO_REVIEW_HASH } : state;
  };
  const refresh = () => client.invalidateQueries({ queryKey: rsiKeys.candidate(detail.candidate.id) });
  const group = detail.promotion
    // 멈추지 않은 지침에 꺼진 재개 단추를 두면 멈춘 적이 있는 것으로 읽힌다
    ? AFTER_APPROVAL.filter((a) => a !== "resume" || detail.promotion?.paused_at)
    // 다시 재기는 판정이 낡았을 때만 뜻이 있다. 판정이 이미 끝난 후보에 "이미 결정됨"인 판정 단추를 두면 승인까지 끝난 것으로 읽힌다
    : BEFORE_APPROVAL.filter((a) => {
      const { allowed, blocked_by: why } = stateOf(a);
      // 비평은 직접 쓴 것에 한 번만 한다 — 할 것이 남았을 때만 둔다
      if (a === "critique") return allowed || why === "no_critic_model";
      return a === "remeasure" ? allowed : a !== "judge" || why !== "already_decided";
    });
  /** 결정이 끝나 더 할 일이 없다 — 누를 수 없는 단추마다 같은 까닭을 되풀이하지 않는다 */
  const settled = group.every((a) => stateOf(a).blocked_by === "already_decided");
  const nameOf = (action: RsiAction, to: string | null | undefined) =>
    to ? t(`actions.${action}To`, { step: label("steps", to) }) : t(`actions.${action}`);

  /** 어기지는 않았지만 사람이 보아야 할 것 — 비용 상한 초과 */
  const toReview = asking?.seen.gate?.conditions.flatMap((c) => (c.result === "review" ? c.reasons.map((r) => `${c.id}:${r}`) : [])) ?? [];

  const run = async (reason: string) => {
    if (!asking) return;
    const { action, to, seen: { candidate } } = asking;
    /** 답을 기다리는 사이 새로 연 창은 닫지 않는다 */
    const close = () => onAsk((now) => (now === asking ? null : now));
    onConflict(null);
    try {
      await RsiAdminApi.act(candidate.id, action, { reason, ...(to ? { to } : {}), ...(action === "approve" ? { review_hash: candidate.review_hash } : {}) });
      close();
      onConflict(null);
      notify({ tone: "success", message: t(`actions.${action}Done`) });
    } catch (e) {
      // 그사이 상태가 바뀌었다 — 같은 물음을 다시 보내도 되지 않으므로 닫고, 새 상태와 까닭을 보인다
      if (!isRsiConflict(e)) throw e;
      close();
      onConflict(refusal(e));
    }
    await client.invalidateQueries({ queryKey: rsiKeys.all });
  };

  return (
    <Card data-testid="rsi-actions">
      <CardHeader><CardTitle>{t("actions.title")}</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {conflict && <p role="alert" className="break-words rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">{conflict}</p>}
        {next && (
          <Link href={candidateHref(next)} className="inline-flex h-9 w-full items-center justify-center rounded-md border border-border-strong bg-surface px-4 text-sm font-medium text-fg transition hover:bg-surface-2 pointer-coarse:h-11">
            {t("actions.openNext", { id: next })}
          </Link>
        )}
        {!next && settled && <p className="text-xs text-muted">{label("blocked", "already_decided")}</p>}
        {!next && !settled && <DecidingNote target={target} asking={asking !== null} />}
        {!next && !settled && group.map((action) => {
          const state = stateOf(action);
          return (
            <div key={action}>
              <DecideButton
                target={target}
                className="w-full pointer-coarse:h-11"
                data-action={action}
                variant={DANGER.includes(action) ? "danger" : action === "approve" || action === "advance" ? "default" : "outline"}
                disabled={!state.allowed}
                aria-describedby={state.allowed ? undefined : `rsi-blocked-${action}`}
                onClick={() => {
                  onConflict(null);
                  onAsk({ action, to: state.to ?? null, seen: detail });
                  // 재개하면 그때까지의 안전 이벤트를 확인한 것으로 본다 — 멈춘 뒤에 더 나온 것까지 보고 정하게 한다
                  if (action === "resume") void refresh();
                }}
              >
                {nameOf(action, state.to)}
              </DecideButton>
              {!state.allowed && (
                <p id={`rsi-blocked-${action}`} className={`mt-1 text-xs ${NEEDS_STEP.includes(state.blocked_by) ? "text-warn" : "text-muted"}`}>
                  {state.blocked_by ? label("blocked", state.blocked_by) : t("blocked.unknown")}
                </p>
              )}
              {state.blocked_by === NO_REVIEW_HASH && <Button size="sm" variant="outline" className="mt-1.5 pointer-coarse:h-11" onClick={() => void refresh()}>{t("refresh")}</Button>}
            </div>
          );
        })}
      </CardContent>
      {asking && (
        <ReasonDialog
          target={target}
          title={nameOf(asking.action, asking.to)}
          description={
            <>
              <p>{t(`actions.${asking.action}Confirm`)}</p>
              {asking.action === "approve" && toReview.length > 0 && <div><p className="text-warn">{t("actions.approveReview")}</p><ReasonList codes={toReview} /></div>}
              {asking.action === "approve" && <LeakCheck text={asking.seen.diff.added} evidence={asking.seen.evidence} />}
              {asking.action === "resume" && detail.promotion && <PauseFacts promotion={detail.promotion} />}
              {asking.action === "advance" && asking.to &&EVERYONE_STEPS.includes(asking.to) && <p className="text-warn">{t("actions.advanceEveryone")}</p>}
            </>
          }
          confirmLabel={nameOf(asking.action, asking.to)}
          danger={DANGER.includes(asking.action)}
          waitMs={CRITIQUES.includes(asking.action) ? CLIENT_TIMING.RSI_CRITIQUE_WAIT_MS : undefined}
          onClose={() => onAsk(null)}
          onConfirm={run}
        />
      )}
    </Card>
  );
}
