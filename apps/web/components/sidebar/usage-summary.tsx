"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import { useAppStore } from "@/lib/store";
import { SIDEBAR_USAGE_DANGER_PCT, SIDEBAR_USAGE_STALE_MS, SIDEBAR_USAGE_WARN_PCT } from "@/lib/constants/sidebar";
import { cn } from "@/lib/utils";
import { FOCUS_RING, ROW_HOVER } from "./styles";

interface QuotaWindow {
  used: number;
  limit: number;
}

/** `GET /api/usage/quota` — LLMClient 가 실제로 검사하는 per-user 버킷(시간·주). 한도 0 은 무제한 */
interface QuotaStatus {
  hourly: QuotaWindow;
  weekly: QuotaWindow;
}

/** 보일 창 하나 — 주간 한도가 있으면 주간, 없으면 시간당. 둘 다 무제한이면 없음 */
export function pickQuotaWindow(q: QuotaStatus | null | undefined): { window: "weekly" | "hourly"; pct: number } | null {
  if (!q) return null;
  const pick = q.weekly?.limit > 0 ? ("weekly" as const) : q.hourly?.limit > 0 ? ("hourly" as const) : null;
  if (!pick) return null;
  const w = q[pick];
  return { window: pick, pct: Math.min(100, Math.round((w.used / w.limit) * 100)) };
}

/**
 * 사이드바 아래 사용량 요약 — 지금 있는 쿼터 API 로 보일 수 있는 것만(시안의 "이번 달 토큰"은 서버에 월 쿼터가 없어
 * 주간 쿼터로 보인다). 한도가 없거나 읽지 못하면 그리지 않는다. 누르면 사용량 화면.
 */
export function UsageSummary({ userId }: { userId: string }) {
  const t = useTranslations("sidebar.usage");
  const { data, refetch } = useQuery<QuotaStatus | null>({
    queryKey: ["usage-quota", userId],
    queryFn: async () => {
      const res = await ApiClient.get<ApiSuccess<{ quota: QuotaStatus | null }>>("/api/usage/quota", {
        redirectOnUnauthorized: false,
      });
      return res?.data?.quota ?? null;
    },
    staleTime: SIDEBAR_USAGE_STALE_MS,
    retry: false,
  });

  // 답변이 끝나면(isGenerating true→false) 다시 읽는다 — 방금 쓴 토큰이 막대에 바로 보이게
  const isGenerating = useAppStore((s) => s.isGenerating);
  const wasGenerating = useRef(isGenerating);
  useEffect(() => {
    if (wasGenerating.current && !isGenerating) void refetch();
    wasGenerating.current = isGenerating;
  }, [isGenerating, refetch]);

  const picked = pickQuotaWindow(data);
  if (!picked) return null;
  const label = t(picked.window);
  const tone =
    picked.pct >= SIDEBAR_USAGE_DANGER_PCT ? "bg-danger" : picked.pct >= SIDEBAR_USAGE_WARN_PCT ? "bg-warn" : "bg-fg-2";

  return (
    <Link
      href="/usage"
      aria-label={t("aria", { label, pct: picked.pct })}
      className={cn("mb-2 grid gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted", FOCUS_RING, ROW_HOVER)}
    >
      <span className="flex justify-between gap-2">
        <span>{label}</span>
        <span className="tabular-nums">{picked.pct}%</span>
      </span>
      <span className="block h-1 overflow-hidden rounded-pill bg-surface-3" aria-hidden>
        <span className={cn("block h-full rounded-pill", tone)} style={{ width: `${picked.pct}%` }} />
      </span>
    </Link>
  );
}
