"use client";

/**
 * 끝난(또는 본문이 흐르기 시작한) 답의 활동 요약 알약 — "검색 1회 · 3곳 읽음 · 9초".
 * 펼치면 그 답의 도구 카드와 생각 타임라인이 그대로 나온다(TurnDetails). 펼칠 것이 없으면(출처만 있는 기록의 답 등) 단추가 아닌 글자로 둔다.
 * 시간은 이번 브라우저에서 잰 턴에만 붙는다 — 다시 연 기록의 답은 서버에 시간이 없다.
 */
import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Brain, ChevronDown, Globe, Wrench } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/lib/store";
import { currentActivity, summarizeTurn, turnSummaryIcon, turnSummaryParts, type TurnSummary } from "@/lib/turn-summary";
import type { SearchSourceRef } from "@openmake/shared-types";
import { artifactFileName } from "@/lib/artifact-download";
import type { ToolCallView } from "@/lib/tool-calls";
import { ToolCallCards } from "./tool-call-cards";
import { ThinkingTimeline } from "./thinking-timeline";
import { ActivityLine, AnswerMark, useNow, type AnswerMarkState } from "./activity-line";

const ICONS = { web: Globe, tool: Wrench, thought: Brain } as const;

/** 요약 문구 — 조각을 " · " 로 잇는다. 셀 것이 없으면 빈 문자열 */
export function useTurnSummaryText() {
  const t = useTranslations("chat.activity.summary");
  return (s: TurnSummary): string =>
    turnSummaryParts(s)
      .map((p) => t(p.key, { count: p.count }))
      .join(" · ");
}

export function TurnSummaryPill({
  summary,
  expandable,
  expanded,
  onToggle,
  controlsId,
}: {
  summary: TurnSummary;
  expandable: boolean;
  expanded: boolean;
  onToggle: () => void;
  controlsId?: string;
}) {
  const textOf = useTurnSummaryText();
  const text = textOf(summary);
  if (!text) return null;
  const Icon = ICONS[turnSummaryIcon(summary)];
  const cls = "inline-flex min-h-7 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-[13px] text-muted ring-1 ring-inset ring-border";
  const body = (
    <>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate" data-testid="turn-summary-text">{text}</span>
      {expandable && <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", expanded && "rotate-180")} aria-hidden />}
    </>
  );
  if (!expandable) {
    return <span data-testid="turn-summary" className={cls}>{body}</span>;
  }
  return (
    <button
      type="button"
      data-testid="turn-summary"
      aria-expanded={expanded}
      aria-controls={controlsId}
      onClick={onToggle}
      className={cn(cls, "transition-colors hover:bg-surface-2 hover:text-fg pointer-coarse:min-h-11")}
    >
      {body}
    </button>
  );
}

/**
 * 펼친 활동 — 지금의 도구 카드와 생각 타임라인 그대로, 머리 로고 아래 세로 선 위에.
 * 생각은 펼치자마자 보이게 연다(헤드라인을 다시 눌러 접을 수 있다).
 */
export function TurnDetails({
  id,
  calls,
  sources,
  reasoning,
  reasoningSummary,
  thinkingActive,
  done,
}: {
  id: string;
  calls: readonly ToolCallView[];
  /** 웹검색 출처 — "페이지 N곳 읽음 · 도메인" 줄 */
  sources?: readonly SearchSourceRef[];
  reasoning?: string;
  reasoningSummary?: string;
  thinkingActive: boolean;
  done: boolean;
}) {
  const t = useTranslations("chat.activity");
  return (
    // 시안 .x-steps — 답 머리 로고(26) + 사이 10 만큼 들여(36) 1.5px 세로 선, 위 10 · 아래 2 · 선에서 16
    <div id={id} role="region" aria-label={t("detailsRegion")} className="mb-3.5 ml-9 mt-0.5 border-l-[1.5px] border-border pb-0.5 pl-4 pt-2.5">
      {/* 다시 연 대화는 도구 호출 기록이 없고 출처만 남는다 — 출처만으로도 "페이지 N곳 읽음 · 도메인" 줄을 그린다(L9) */}
      {(calls.length > 0 || (sources?.length ?? 0) > 0) && <ToolCallCards calls={calls} sources={sources} />}
      {reasoning && (
        <ThinkingTimeline reasoning={reasoning} summary={reasoningSummary} thinkingActive={thinkingActive} done={done} defaultOpen />
      )}
    </div>
  );
}

const EMPTY_CALLS: readonly ToolCallView[] = [];

/**
 * 답 머리 — 로고 + (생성 중) 활동 한 줄 또는 (본문이 흐르거나 끝난 뒤) 요약 알약, 펼치면 그 아래 도구 카드·생각.
 * live 는 지금 생성 중인 턴(흐르는 답 또는 첫 토큰 전 자리) — 도구 호출은 store 의 turnToolCalls 를, 끝난 답은 메시지에 옮겨진 toolCalls 를 받는다.
 * 본문이 흐르는 동안에도 도구가 돌거나 승인을 기다리면 활동 한 줄로 돌아간다.
 */
export function AnswerHead({
  live,
  calls = EMPTY_CALLS,
  reasoning,
  reasoningSummary,
  sources = 0,
  sourceList,
  searchCount,
  elapsedMs,
  contentStarted,
  interrupted = false,
}: {
  live: boolean;
  calls?: readonly ToolCallView[];
  reasoning?: string;
  reasoningSummary?: string;
  sources?: number;
  /** 웹검색 출처 — 펼친 단계의 "페이지 N곳 읽음 · 도메인" 줄 */
  sourceList?: readonly SearchSourceRef[];
  /** 이 답의 웹 검색 횟수(D12 — ws search_count · 저장값). 있으면 알약의 "검색 N회" 가 이 값이다 */
  searchCount?: number;
  elapsedMs?: number;
  contentStarted: boolean;
  /** 멈추거나 오류로 끊긴 답 — 캐릭터는 완료가 아니라 쉼(idle) 표정 */
  interrupted?: boolean;
}) {
  const activeTool = useAppStore((s) => s.activeTool);
  const preparing = useAppStore((s) => s.preparing);
  const approvalPending = useAppStore((s) => s.pendingChatApprovals.length > 0);
  const agent = useAppStore((s) => s.activeAgent);
  const skills = useAppStore((s) => s.activeSkills);
  const startedAt = useAppStore((s) => s.turnStartedAt);
  // 지금 받는 아티팩트 — 활동 줄이 "아티팩트 만드는 중 · 파일 이름"(시안 v2, AR6). 받는 동안은 본문이 흘러도 활동 줄로 둔다
  const making = useAppStore((s) => (live ? s.artifacts.find((a) => a.streaming) : undefined));
  const makingFile = making ? artifactFileName({ title: making.title, kind: making.kind, lang: making.lang }) : null;
  // 펼침 — 사용자가 고르지 않았으면 생성 중에만 펼친다(시안 v2: 생성 중 단계가 보이고 끝나면 알약으로 접힌다, S5).
  // 턴이 끝나면 고른 값도 비워 접는다 — 끝난 답들이 펼친 채 쌓이지 않게. 끝난 뒤 다시 펼치면 그 값을 따른다.
  const [picked, setPicked] = useState<boolean | null>(null);
  const [wasLive, setWasLive] = useState(live);
  if (wasLive !== live) {
    setWasLive(live);
    if (!live) setPicked(null);
  }
  const open = picked ?? live;
  const detailsId = useId();
  const expandable = calls.length > 0 || !!reasoning;
  const busy = live && (!contentStarted || !!activeTool || approvalPending || !!makingFile || !!preparing);
  // 본문이 흐르는 동안의 알약도 초를 센다(시안 "검색 1회 · 3곳 읽음 · 6초") — 끝나면 메시지에 남은 턴 시간으로 바뀐다
  const now = useNow(live && !busy && startedAt !== null);
  const toggle = () => setPicked(!open);
  let head: ReactNode;
  if (busy) {
    const activity = currentActivity({
      approvalPending,
      activeTool,
      thinking: !!reasoning && !contentStarted,
      thinkingHeadline: reasoningSummary,
      agent,
      skills,
      artifactFileName: makingFile,
      preparing,
    });
    head = <ActivityLine activity={activity} startedAt={startedAt} expandable={expandable} expanded={open} onToggle={toggle} controlsId={open ? detailsId : undefined} />;
  } else {
    // 흐르는 중엔 시작 시각부터 지금까지(모르면 초 없이), 끝난 턴은 잰 시간
    const liveMs = startedAt !== null ? Math.max(0, now - startedAt) : undefined;
    const summary = summarizeTurn({ toolCalls: calls, sources, searchCount, reasoning: !!reasoning, elapsedMs: live ? liveMs : elapsedMs });
    head = <TurnSummaryPill summary={summary} expandable={expandable} expanded={open} onToggle={toggle} controlsId={open ? detailsId : undefined} />;
  }
  const markState: AnswerMarkState = live ? (approvalPending ? "ask" : "thinking") : interrupted ? "idle" : "done";
  return (
    <>
      <div className="mb-2 flex min-h-7 min-w-0 items-center gap-2.5">
        <AnswerMark state={markState} />
        {head}
      </div>
      {open && expandable && (
        <TurnDetails
          id={detailsId}
          calls={calls}
          sources={sourceList}
          reasoning={reasoning}
          reasoningSummary={reasoningSummary}
          thinkingActive={live && !contentStarted}
          done={!live || contentStarted}
        />
      )}
    </>
  );
}
