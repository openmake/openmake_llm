"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { EmbedModelState } from "@openmake/shared-types";
import { CheckCircle2, CircleDashed, CircleSlash, Layers, ListPlus, PauseCircle, XCircle, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/primitives";
import { useDateFormat } from "@/lib/date-format";
import type { EmbedStatus } from "./embed-status";
import { EXTERNAL_KEYS_HREF } from "./model-assignments-constants";

const LOOK: Record<EmbedModelState, { icon: LucideIcon; tone: "success" | "danger" | "warn" | "accent" | "neutral" }> = {
  unknown: { icon: CircleDashed, tone: "neutral" },
  ok: { icon: CheckCircle2, tone: "success" },
  blocked: { icon: XCircle, tone: "danger" },
  resting: { icon: PauseCircle, tone: "warn" },
  filling: { icon: ListPlus, tone: "accent" },
  budget_exhausted: { icon: CircleSlash, tone: "warn" },
  too_large: { icon: Layers, tone: "warn" },
};

/**
 * 임베딩 배정의 최근 상태 한 줄 — 도구 선별과 검색 순서에 쓰는 호출만 본다(문서 검색의 임베딩은 길이 다르다).
 * 막혀도 작업은 낱말 방식으로 이어져 눈에 띄지 않으므로 배정 화면에서 알린다. 상태마다 아이콘과 글이 다르다(색만으로 가르지 않는다).
 */
export function EmbedStatusLine({ status, external }: { status: EmbedStatus; /** 사용자의 키로 부르는 외부 모델인가(아니면 서버의 모델) */ external: boolean }) {
  const t = useTranslations("modelAssignments.embedStatus");
  const { dayTime } = useDateFormat();
  const now = new Date();
  const { state, reason, since, until, fill, budget } = status;
  const { icon: Icon, tone } = LOOK[state];
  const failing = state === "blocked" || state === "resting";
  const aboutKey = reason === "key_rejected" || reason === "forbidden";
  const details = failing
    ? [
        // 서버의 모델이 막히면 사용자가 고칠 키가 없다 — 관리자에게 알리게 한다
        t(`why.${state === "blocked" && !external ? "server_model" : (reason ?? "other")}`),
        since && t("since", { time: dayTime(since, now) }),
        until ? t("until", { time: dayTime(until, now) }) : t("retry"),
      ]
    : [
        state !== "filling" && t(`detail.${state}`),
        state === "budget_exhausted" && budget && t("budget", budget),
        state === "budget_exhausted" && until && t("budgetReset", { time: dayTime(until, now) }),
      ];
  const text = [...details, fill && (state === "filling" || fill.done < fill.total) && t("fill", fill)].filter(Boolean).join(" ");
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted" data-embed-state={state}>
      <span>{t("scope")}</span>
      <Badge tone={tone} className="shrink-0 whitespace-nowrap">
        <Icon className="h-3 w-3" aria-hidden />
        {/* 5xx 같은 실패는 쉬지 않고 다음에 바로 다시 부른다 */}
        {t(`state.${state === "resting" && !until ? "failed" : state}`)}
      </Badge>
      {text && <span className="min-w-0 break-words">{text}</span>}
      {state === "blocked" && aboutKey && external && (
        <Link href={EXTERNAL_KEYS_HREF} className="font-medium text-accent underline-offset-2 hover:underline">
          {t("openKeys")}
        </Link>
      )}
    </div>
  );
}
