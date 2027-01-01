"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { QuotaBar } from "@/components/usage/quota-bar";
import { toBcp47 } from "@/i18n/config";
import { ApiClient } from "@/lib/api-client";

const fmtNum = (n: number, locale: string) => n.toLocaleString(locale);

interface MonitoringDailyDatasets {
  requests: number[];
  tokens: number[];
  errors: number[];
  avgResponseTime: number[];
}

interface MonitoringDaily {
  labels: string[];
  datasets: MonitoringDailyDatasets;
}

interface MonitoringHourly {
  labels: string[];
  datasets: { requests: number[]; tokens: number[] };
}

/** 전역 tracker 기준 쿼터(GET /api/monitoring/quota) — per-user 와 다른 관측치라 admin 섹션에만 둔다. */
interface MonitoringQuota {
  hourly: { used: number; limit: number; remaining: number | null };
  weekly: { used: number; limit: number; remaining: number | null };
}

export function SystemTokenMonitor() {
  const t = useTranslations("usage");
  const locale = toBcp47(useLocale());
  const [daily, setDaily] = useState<MonitoringDaily | null>(null);
  const [hourly, setHourly] = useState<MonitoringHourly | null>(null);
  const [quota, setQuota] = useState<MonitoringQuota | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.allSettled([
      ApiClient.get<{ data: MonitoringDaily }>("/api/monitoring/usage/daily?days=7", options),
      ApiClient.get<{ data: MonitoringHourly }>("/api/monitoring/usage/hourly", options),
      ApiClient.get<{ data: MonitoringQuota }>("/api/monitoring/quota", options),
    ]).then(([d, h, q]) => {
      if (controller.signal.aborted) return;
      if (d.status === "fulfilled") setDaily(d.value.data ?? null);
      if (h.status === "fulfilled") setHourly(h.value.data ?? null);
      if (q.status === "fulfilled") setQuota(q.value.data ?? null);
      setVisible(true);
    });
    return () => controller.abort();
  }, []);

  if (!visible || (!daily?.labels.length && !hourly?.labels.length && !quota)) return null;

  const maxDailyTokens = Math.max(
    1,
    ...(daily?.datasets.tokens ?? []),
  );
  const maxHourlyTokens = Math.max(
    1,
    ...(hourly?.datasets.tokens ?? []),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("systemMonitorTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {quota && quota.hourly.limit <= 0 && quota.weekly.limit <= 0 && (
          <p className="text-sm text-muted">{t("globalWindowTokens", {
            hourly: fmtNum(quota.hourly.used, locale), weekly: fmtNum(quota.weekly.used, locale),
          })}</p>
        )}
        {/* 전역 쿼터 소진율 (서버 전체 기준 — 개인 쿼터와 별개) */}
        {quota && (quota.hourly.limit > 0 || quota.weekly.limit > 0) && (
          <div className="space-y-4">
            <p className="text-xs font-medium text-fg-2">{t("globalQuotaTitle")}</p>
            {quota.hourly.limit > 0 && (
              <QuotaBar
                label={t("quotaHourly")}
                win={quota.hourly}
                locale={locale}
                resetLabel={t("globalQuotaNote")}
              />
            )}
            {quota.weekly.limit > 0 && (
              <QuotaBar
                label={t("quotaWeekly")}
                win={quota.weekly}
                locale={locale}
                resetLabel={t("globalQuotaNote")}
              />
            )}
          </div>
        )}

        {/* 일별 토큰 바 차트 */}
        {daily && daily.labels.length > 0 && (
          <div>
            <p className="mb-3 text-xs font-medium text-fg-2">{t("dailyTokens7d")}</p>
            <div className="flex h-36 items-end gap-1.5">
              {daily.labels.map((label, i) => {
                const tokens = daily.datasets.tokens[i] ?? 0;
                const pct = Math.max(2, Math.round((tokens / maxDailyTokens) * 100));
                return (
                  <div
                    key={label}
                    className="group flex h-full flex-1 flex-col items-center justify-end gap-1"
                    title={t("tokenTooltip", { date: label, count: fmtNum(tokens, locale) })}
                  >
                    <span className="text-[10px] text-muted opacity-0 transition group-hover:opacity-100">
                      {fmtNum(tokens, locale)}
                    </span>
                    <div
                      className="w-full rounded-t bg-accent/75 transition group-hover:bg-accent"
                      style={{ height: `${pct}%` }}
                    />
                    <span className="font-mono text-[9px] text-muted">
                      {label.slice(-5)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 시간별 토큰 바 차트 */}
        {hourly && hourly.labels.length > 0 && (
          <div>
            <p className="mb-3 text-xs font-medium text-fg-2">{t("hourlyTokens")}</p>
            <div className="flex h-28 items-end gap-0.5">
              {hourly.labels.map((label, i) => {
                const tokens = hourly.datasets.tokens[i] ?? 0;
                const pct = Math.max(2, Math.round((tokens / maxHourlyTokens) * 100));
                return (
                  <div
                    key={label}
                    className="group flex h-full flex-1 flex-col items-center justify-end gap-0.5"
                    title={t("tokenTooltip", { date: label, count: fmtNum(tokens, locale) })}
                  >
                    <div
                      className="w-full rounded-t bg-success-soft transition group-hover:bg-success"
                      style={{ height: `${pct}%` }}
                    />
                    {i % 4 === 0 && (
                      <span className="font-mono text-[8px] text-muted">
                        {label}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
