"use client";

/**
 * 답 머리의 활동 표시 — 생성 중엔 "지금 하는 일" 한 줄 + 경과 초(흐르는 빛은 생성 중에만), 쌓이던 도구 카드·"분석 중…" 점 3개를 대신한다.
 * 로고 자리는 AnswerMark 한 곳에 모았다 — 캐릭터(Mark ① 코어)의 표정이 턴 상태를 따른다.
 * 집계·문구 선택 규칙은 lib/turn-summary(순수 함수), 끝난 뒤의 요약 알약은 turn-summary.tsx.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { Mark } from "@/components/brand/mark";
import { cn } from "@/lib/utils";
import { elapsedSeconds, type Activity } from "@/lib/turn-summary";

/** 경과 초를 다시 그리는 주기(ms) */
const ELAPSED_TICK_MS = 1000;

/** 답 머리 캐릭터의 표정 — 생각 중(생성 중) · 되묻기(승인 대기) · 완료 · 쉼(끊긴 답) */
export type AnswerMarkState = "thinking" | "done" | "idle" | "ask";

/** 답 머리 캐릭터 크기(px) — 시안 v2 답 머리 26px */
const ANSWER_MARK_SIZE = 26;

/**
 * 답 머리 캐릭터(시안 v2 Mark ① 코어) — 보이는 "OpenMake" 글자를 뺀 대신 이미지 이름으로 누가 답했는지 알린다.
 * 반복 모션은 생성 중(thinking)에만 돈다. 이 자리에서 끝난 답은 완료 파동을 한 번만, 처음부터 끝나 있던 답(다시 연 대화)은
 * 파동 없이 표정만 그린다 — 대화를 열 때마다 답 수만큼 파동이 터지지 않게.
 */
export function AnswerMark({ state }: { state: AnswerMarkState }) {
  const [doneAtMount] = useState(state === "done");
  return (
    <Mark
      kind="core"
      state={state}
      size={ANSWER_MARK_SIZE}
      once
      still={state === "done" && doneAtMount}
      label="OpenMake"
      className="shrink-0"
    />
  );
}

/** active 인 동안만 1초마다 현재 시각을 갱신한다 — 활동 줄의 경과 초 · 흐르는 답의 요약 알약 초 */
export function useNow(active: boolean): number {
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
        // 에이전트 이름은 입력창 위 칩이 이미 보인다 — 활동 줄은 "생각하는 중"(시안 v2, L1)
        return t("activity.thinking");
      case "skills":
        return t("thinking.skillsApplying", { skills: a.skills.join(", ") });
      case "artifact":
        return t("activity.makingArtifact", { file: a.fileName });
      case "preparing":
        return t(a.making === "tool" ? "activity.preparingTool" : "activity.preparingAnswer");
      default:
        return t("thinking.analyzing");
    }
  };
}

/**
 * 활동 한 줄 — 지금 하는 일 + 경과 초. 승인 대기처럼 멈춰 기다리는 동안엔 빛을 흘리지 않는다.
 * 줄 글자는 secondary(fg-2) — 시안 v2 `.x-activity`.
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
            : // 움직임을 줄이면 멈춘 빛(muted) 대신 fg-2 한 색 — 시안 html.motion-off .x-activity .lab
              "bg-[linear-gradient(90deg,var(--muted)_0%,var(--muted)_40%,var(--fg)_50%,var(--muted)_60%,var(--muted)_100%)] bg-[length:250%_100%] bg-clip-text text-transparent [animation:activity-shimmer_var(--duration-shimmer,2.2s)_linear_infinite] motion-reduce:bg-none motion-reduce:text-fg-2 motion-reduce:[animation:none]",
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
      <span data-testid="activity-line" className="inline-flex min-w-0 items-center gap-2 text-sm text-fg-2">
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
      className="inline-flex min-h-7 min-w-0 items-center gap-2 rounded-md text-left text-sm text-fg-2 transition-colors hover:bg-surface-2"
    >
      {inner}
    </button>
  );
}
