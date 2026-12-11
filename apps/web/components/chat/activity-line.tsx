"use client";

/**
 * 답 머리의 활동 표시 — 생성 중엔 "지금 하는 일" 한 줄 + 경과 초(흐르는 빛은 생성 중에만), 쌓이던 도구 카드·"분석 중…" 점 3개를 대신한다.
 * 로고 자리는 AnswerMark 한 곳에 모았다 — 캐릭터(Mark)로 바꿀 때 여기만 고친다.
 * 집계·문구 선택 규칙은 lib/turn-summary(순수 함수), 끝난 뒤의 요약 알약은 turn-summary.tsx.
 */
import { useEffect, useState } from "react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { elapsedSeconds, type Activity } from "@/lib/turn-summary";

/** 경과 초를 다시 그리는 주기(ms) */
const ELAPSED_TICK_MS = 1000;

/** 답 머리 로고의 상태 — 캐릭터로 바꾸면 표정(생각 중·완료·되묻기)으로 쓴다 */
export type AnswerMarkState = "thinking" | "done" | "idle" | "ask";

/** 답 머리 로고 — 보이는 "OpenMake" 글자를 뺀 대신 대체 텍스트로 누가 답했는지 알린다 */
export function AnswerMark({ state }: { state: AnswerMarkState }) {
  return (
    <Image
      src="/logo.svg"
      alt="OpenMake"
      width={26}
      height={26}
      data-state={state}
      className="h-6.5 w-6.5 shrink-0 object-contain"
    />
  );
}

/** active 인 동안만 1초마다 현재 시각을 갱신한다 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/** 활동 → 문구 */
function useActivityLabel() {
  const t = useTranslations("chat");
  return (a: Activity): string => {
    switch (a.kind) {
      case "approval":
        return t("activity.awaitingApproval");
      case "search":
        return t("activity.searching");
      case "read":
        return t("activity.reading");
      case "tool":
        return t("tool.running", { tool: a.tool });
      case "thinking":
        return a.headline ?? t("activity.thinking");
      case "agent":
        return t("thinking.agentAnalyzing", { agent: a.agent });
      case "skills":
        return t("thinking.skillsApplying", { skills: a.skills.join(", ") });
      default:
        return t("thinking.analyzing");
    }
  };
}

/**
 * 활동 한 줄 — 지금 하는 일 + 경과 초. 승인 대기처럼 멈춰 기다리는 동안엔 빛을 흘리지 않는다.
 * 펼칠 것(도구 호출·생각)이 있으면 줄 전체가 펼치기 단추가 된다(aria-expanded).
 */
export function ActivityLine({
  activity,
  startedAt,
  expandable = false,
  expanded = false,
  onToggle,
  controlsId,
}: {
  activity: Activity;
  /** 턴 시작 시각 — 모르면(새로 고친 뒤 이어받기 등) 초를 보이지 않는다 */
  startedAt: number | null;
  expandable?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  controlsId?: string;
}) {
  const t = useTranslations("chat");
  const labelOf = useActivityLabel();
  const waiting = activity.kind === "approval";
  const now = useNow(startedAt !== null && !waiting);
  const seconds = startedAt !== null ? elapsedSeconds(startedAt, now) : null;
  const inner = (
    <>
      <span
        data-testid="activity-label"
        data-shimmer={waiting ? undefined : "on"}
        className={cn(
          "min-w-0 truncate",
          waiting
            ? "text-fg-2"
            : "bg-[linear-gradient(90deg,var(--muted)_0%,var(--muted)_40%,var(--fg)_50%,var(--muted)_60%,var(--muted)_100%)] bg-[length:250%_100%] bg-clip-text text-transparent [animation:activity-shimmer_var(--duration-shimmer,2.2s)_linear_infinite]",
        )}
      >
        {labelOf(activity)}
      </span>
      {seconds !== null && !waiting && (
        <span data-testid="activity-elapsed" className="shrink-0 font-mono text-xs tabular-nums text-muted">
          {t("activity.elapsed", { seconds })}
        </span>
      )}
      {expandable && (
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-muted transition-transform", expanded && "rotate-180")} aria-hidden />
      )}
    </>
  );
  if (!expandable) {
    return (
      <span data-testid="activity-line" className="inline-flex min-w-0 items-center gap-2 text-sm">
        {inner}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-testid="activity-line"
      aria-expanded={expanded}
      aria-controls={controlsId}
      onClick={onToggle}
      className="inline-flex min-h-7 min-w-0 items-center gap-2 rounded-md text-left text-sm transition-colors hover:bg-surface-2"
    >
      {inner}
    </button>
  );
}
