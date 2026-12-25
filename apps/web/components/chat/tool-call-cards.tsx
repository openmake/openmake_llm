"use client";

import { useTranslations } from "next-intl";
import { ChevronRight, FileText, Search, Wrench } from "lucide-react";
import type { SearchSourceRef } from "@openmake/shared-types";
import type { ToolCallView } from "@/lib/tool-calls";
import { retryAtOf, useDeniedLabel, useRetryNow } from "@/lib/tool-denial-labels";
import { buildTurnSteps, type TurnStep } from "@/lib/turn-steps";
import { cn } from "@/lib/utils";
import { AllowedServerNote } from "./allowed-server-note";

/** 단계 점 — 시안 .x-steps li::before: 7 · 세로 선(왼쪽 1.5) 위. 끝남 fg-2, 도는 중 accent + 고리, 실패 danger, 거절 warn */
const DOT =
  "before:absolute before:-left-[20.5px] before:top-[6px] before:h-[7px] before:w-[7px] before:rounded-full before:content-['']";
const DOT_TONE: Record<ToolCallView["status"], string> = {
  done: "before:bg-fg-2",
  running: "before:bg-accent before:shadow-[0_0_0_3px_var(--accent-ring)]",
  error: "before:bg-danger",
  denied: "before:bg-warn",
};
const ICONS = { search: Search, pages: FileText, tool: Wrench } as const;

/**
 * 답 한 번의 단계 — 도구 호출을 사람이 읽는 줄로(시안 v2 .x-steps, L9): "웹 검색 · “검색어”" · "페이지 3곳 읽음 · 도메인" · 그 밖의 도구 이름 · 상태 · 시간.
 * 인자 · 결과 앞부분(서버가 가리고 자른 요약)이 있는 줄은 눌러 펼친다 — 종전 도구 카드가 보이던 것을 그대로 남긴다.
 * 사용자가 이 대화에서 계속 허용한 서버의 호출은 줄에 "이 대화에서 허용됨" 을 붙이고, 펼치면 허용을 거둘 수 있다.
 * 목록 이름(aria-label)은 종전 "도구 호출" 그대로.
 */
export function ToolCallCards({ calls, sources = [] }: { calls: readonly ToolCallView[]; sources?: readonly SearchSourceRef[] }) {
  const t = useTranslations("chat.toolCards");
  const deniedLabel = useDeniedLabel();
  const steps = buildTurnSteps(calls, sources);
  // 서킷 차단의 남은 시간 기준 — 그 결과를 받은 시각(deniedAt). 문구가 바뀌는 순간에만 지금을 다시 읽는다(lib/tool-denial-labels)
  const now = useRetryNow(steps.map((s) => (s.kind === "tool" && s.status === "denied" ? retryAtOf(s, s.deniedAt) : null)));
  if (steps.length === 0) return null;
  const labelOf = (s: TurnStep): string => {
    if (s.kind === "search") return s.query ? t("searchFor", { query: s.query }) : t("search");
    if (s.kind === "pages") return [t("pagesRead", { count: s.count }), ...s.domains].join(" · ");
    // 실행하지 않았으니 시간은 없다 — "거절됨 · 사유"(승인 거절 사유 또는 실행 안 정책 거절 종류, 모르는 값이면 "거절됨"만).
    // 서킷 차단은 "일시 차단 · 사유 · 약 N분 뒤 다시" — 머리말·남은 시간은 lib/tool-denial-labels 가 고른다(색·data-step-status 는 거절과 같다)
    if (s.status === "denied") return deniedLabel(s, { since: s.deniedAt, now });
    const state = s.status === "running" ? t("running") : s.status === "error" ? t("failed") : t("done");
    const time = typeof s.durationMs === "number" ? ` · ${t("duration", { seconds: (s.durationMs / 1000).toFixed(1) })}` : "";
    return `${state}${time}`;
  };
  return (
    <ul data-turn-steps="" className="mb-2 grid gap-[9px] text-[13px] leading-normal text-fg-2" aria-label={t("label")}>
      {steps.map((s, i) => {
        const Icon = ICONS[s.kind];
        const details = s.calls.filter((c) => c.args || c.preview);
        const allowed = s.calls.find((c) => c.allowedServer)?.allowedServer;
        const line = (
          <>
            <Icon className="h-[13px] w-[13px] shrink-0" aria-hidden />
            {s.kind === "tool" && <span className="shrink-0 font-mono text-xs text-fg-2">{s.name}</span>}
            <span className={cn("min-w-0 truncate", s.kind === "tool" && "text-muted", s.status === "error" && "text-danger", s.status === "denied" && "text-warn")}>
              {s.kind === "tool" ? `· ${labelOf(s)}` : labelOf(s)}
            </span>
            {s.kind !== "tool" && s.status === "error" && <span className="shrink-0 text-danger">· {t("failed")}</span>}
            {allowed && <span className="shrink-0 text-muted">· {t("serverAllowed")}</span>}
          </>
        );
        return (
          <li key={i} data-step-kind={s.kind} data-step-status={s.status} className={cn("relative list-none", DOT, DOT_TONE[s.status])}>
            {details.length > 0 || allowed ? (
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm [&::-webkit-details-marker]:hidden">
                  {line}
                  <ChevronRight className="h-3 w-3 shrink-0 text-faint transition group-open:rotate-90" aria-hidden />
                </summary>
                <div className="mt-1.5 space-y-1.5">
                  {allowed && <AllowedServerNote server={allowed} />}
                  {details.map((c, j) => (
                    <div key={j} className="space-y-1.5">
                      {c.args && <ToolCallBlock title={t("args")} body={c.args} />}
                      {c.preview && <ToolCallBlock title={t("result")} body={c.preview} danger={c.status === "error"} />}
                    </div>
                  ))}
                </div>
              </details>
            ) : (
              <div className="flex items-center gap-2">{line}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ToolCallBlock({ title, body, danger }: { title: string; body: string; danger?: boolean }) {
  return (
    <div>
      <p className="mb-0.5 text-[10px] font-medium uppercase tracking-wide text-muted">{title}</p>
      <pre className={cn("max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-3 px-2 py-1 font-mono text-[11px]", danger ? "text-danger" : "text-fg-2")}>
        {body}
      </pre>
    </div>
  );
}
