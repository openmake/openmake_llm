"use client";

/**
 * RSI 후보가 승인을 기다린다는 알림 — 승인은 근거를 볼 수 있는 `/admin/rsi` 에서만 하고 여기서는 건수와 링크만 둔다.
 * 관리자가 아니면 요청하지 않는다. 기다리는 것이 없거나 세지 못했으면 아무것도 그리지 않는다.
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Sparkles } from "lucide-react";
import { RsiAdminApi, rsiKeys } from "@/lib/rsi-admin";
import { useAppStore } from "@/lib/store";

export function RsiPendingNotice() {
  const t = useTranslations("adminRsi.pending");
  const isAdmin = useAppStore((s) => s.auth.currentUser?.role) === "admin";
  const { data: waiting } = useQuery({ queryKey: rsiKeys.waiting, queryFn: RsiAdminApi.waiting, staleTime: 0, enabled: isAdmin });
  if (!isAdmin || !waiting) return null;
  return (
    <div role="status" data-testid="rsi-pending" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-2 px-4 py-3 text-sm text-fg">
      <Sparkles className="h-4 w-4 shrink-0 text-accent" aria-hidden />
      <span className="min-w-0">{t("notice", { count: waiting })}</span>
      <Link href="/admin/rsi" className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
        {t("open")} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
      </Link>
    </div>
  );
}
