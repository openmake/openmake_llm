"use client";

import { useTranslations } from "next-intl";
import { ChevronRight, FileText, Search, Wrench } from "lucide-react";
import type { ApprovalRejectReason, SearchSourceRef, ToolPolicyDenialKind } from "@openmake/shared-types";
import type { ToolCallView } from "@/lib/tool-calls";
import { buildTurnSteps, type TurnStep } from "@/lib/turn-steps";
import { cn } from "@/lib/utils";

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
 * 거절 사유 → 문구 키(chat.toolCards.*). 무응답(timeout)과 미룸(parked)은 같은 문구 — 모델에게 가는 거절 글과 같은 묶음(prompts/chat-approval).
 * 중단(abort)은 서버가 거절 카드로 보내지 않는다(사유 문구 없음).
 */
const DENIED_REASON_KEYS: Record<ApprovalRejectReason, string | null> = {
  user: "deniedUser",
  timeout: "deniedTimeout",
  parked: "deniedTimeout",
  unattended: "deniedNoChannel",
  policy_floor: "deniedPolicy",
  abort: null,
};

/** 도구 실행 안 정책 거절의 종류 → 문구 키(chat.toolCards.*) — 서버가 거절한 자리에서 실어 보낸 종류다(결과 글로 되짚지 않는다). */
const DENIED_POLICY_KEYS: Record<ToolPolicyDenialKind, string> = {
  role: "deniedRole",
  hook: "deniedHook",
  egress: "deniedEgress",
  args: "deniedArgs",
  ssrf: "deniedSsrf",
};

/**
 * 답 한 번의 단계 — 도구 호출을 사람이 읽는 줄로(시안 v2 .x-steps, L9): "웹 검색 · “검색어”" · "페이지 3곳 읽음 · 도메인" · 그 밖의 도구 이름 · 상태 · 시간.
 * 인자 · 결과 앞부분(서버가 가리고 자른 요약)이 있는 줄은 눌러 펼친다 — 종전 도구 카드가 보이던 것을 그대로 남긴다.
 * 목록 이름(aria-label)은 종전 "도구 호출" 그대로.
 */
export function ToolCallCards({ calls, sources = [] }: { calls: readonly ToolCallView[]; sources?: readonly SearchSourceRef[] }) {
  const t = useTranslations("chat.toolCards");
  const steps = buildTurnSteps(calls, sources);
  if (steps.length === 0) return null;
  const labelOf = (s: TurnStep): string => {
    if (s.kind === "search") return s.query ? t("searchFor", { query: s.query }) : t("search");
    if (s.kind === "pages") return [t("pagesRead", { count: s.count }), ...s.domains].join(" · ");
    if (s.status === "denied") {
      // 실행하지 않았으니 시간은 없다 — "거절됨 · 사유"(승인 거절 사유 또는 실행 안 정책 거절 종류, 모르는 값이면 "거절됨"만)
      const reasonKey = s.deniedReason
        ? DENIED_REASON_KEYS[s.deniedReason]
        : s.deniedPolicy
          ? (DENIED_POLICY_KEYS[s.deniedPolicy] ?? null)
          : null;
      return reasonKey ? `${t("denied")} · ${t(reasonKey)}` : t("denied");
    }
    const state = s.status === "running" ? t("running") : s.status === "error" ? t("failed") : t("done");
    const time = typeof s.durationMs === "number" ? ` · ${t("duration", { seconds: (s.durationMs / 1000).toFixed(1) })}` : "";
    return `${state}${time}`;
  };
  return (
    <ul data-turn-steps="" className="mb-2 grid gap-[9px] text-[13px] leading-normal text-fg-2" aria-label={t("label")}>
      {steps.map((s, i) => {
        const Icon = ICONS[s.kind];
        const details = s.calls.filter((c) => c.args || c.preview);
        const line = (
          <>
            <Icon className="h-[13px] w-[13px] shrink-0" aria-hidden />
            {s.kind === "tool" && <span className="shrink-0 font-mono text-xs text-fg-2">{s.name}</span>}
            <span className={cn("min-w-0 truncate", s.kind === "tool" && "text-muted", s.status === "error" && "text-danger", s.status === "denied" && "text-warn")}>
              {s.kind === "tool" ? `· ${labelOf(s)}` : labelOf(s)}
            </span>
            {s.kind !== "tool" && s.status === "error" && <span className="shrink-0 text-danger">· {t("failed")}</span>}
          </>
        );
        return (
          <li key={i} data-step-kind={s.kind} data-step-status={s.status} className={cn("relative list-none", DOT, DOT_TONE[s.status])}>
            {details.length > 0 ? (
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm [&::-webkit-details-marker]:hidden">
                  {line}
                  <ChevronRight className="h-3 w-3 shrink-0 text-faint transition group-open:rotate-90" aria-hidden />
                </summary>
                <div className="mt-1.5 space-y-1.5">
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
      <p className="mb-0.5 text-[10px] font-medium uppercase tracking-wide text-faint">{title}</p>
      <pre className={cn("max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-3 px-2 py-1 font-mono text-[11px]", danger ? "text-danger" : "text-fg-2")}>
        {body}
      </pre>
    </div>
  );
}
