"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { RefreshCw, Loader2 } from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  StatCard,
  PageHeader,
  PageBody,
  PageFrame,
  Table,
  Th,
  Td,
} from "@/components/ui/primitives";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import { toBcp47 } from "@/i18n/config";
import { formatClock, formatDay, formatDayTime, formatFull, isoOf } from "@/lib/date-format";
import { cn } from "@/lib/utils";
import { QuotaBar, UnlimitedQuotaLine, type QuotaWindow } from "@/components/usage/quota-bar";

interface UsageSummary {
  periodStart: string;
  periodEnd: string;
  totalTokens: number;
  modelUsage: Record<string, number>;
  daily: Array<{ date: string; tokens: number }>;
  requestMetrics: { requests: number; errors: number; avgResponseTime: number } | null;
}

/* 모델 프로파일 → 모델색 매핑 */
const MODEL_BAR: Record<string, string> = {
  default: "bg-m-default",
  pro: "bg-m-pro",
  fast: "bg-m-fast",
  think: "bg-m-think",
  code: "bg-m-code",
  vision: "bg-m-vision",
  auto: "bg-m-auto",
};
function modelBar(name: string): string {
  const key = Object.keys(MODEL_BAR).find((k) => name.toLowerCase().includes(k));
  return MODEL_BAR[key ?? "auto"];
}

const fmtNum = (n: number | undefined, locale: string) =>
  n != null ? Number(n).toLocaleString(locale) : "-";
const fmtMs = (n?: number) => (n != null && n > 0 ? `${Math.round(n)}ms` : "-");

/* ── 가상 비용 환산 섹션 (일/월/년) — "상용 API 였다면 얼마" (실제 과금 아님) ── */
interface CostBucket {
  period: string;
  tokens: number;
  costUsd: number;
  costKrw: number;
}
interface CostEstimate {
  rates: { INPUT_USD_PER_1M: number; OUTPUT_USD_PER_1M: number; OUTPUT_RATIO: number; USD_KRW: number };
  day: CostBucket[];
  month: CostBucket[];
  year: CostBucket[];
  total: { tokens: number; costUsd: number; costKrw: number };
  /** 토큰 기록 최초 일자 — 그 이전 사용분은 기록 부재로 미포함 */
  coverage?: { since: string | null };
}

/* ── 월 명세서 섹션 (F25 PR-5, GET /api/usage/statements) — 원장(cost_ledger) 기반 실제 회계. 가상 환산(CostEstimateSection)과 구분. */
/** unpricedQuantity — 단가 미등록 수량(그 몫의 0 은 무료가 아니다). null·없음 = 근거를 남기기 전 물질화본 */
interface StatementLine { kind: string; rateKey: string; unit: string; quantity: number; usdMicros: number; unpricedQuantity?: number | null }
interface Statement { periodStart: string; periodEnd: string; totalUsdMicros: number; lines: StatementLine[]; materialized: boolean }

function StatementSection() {
  const t = useTranslations("usage");
  const locale = toBcp47(useLocale());
  const now = new Date();
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
  const [month, setMonth] = useState(months[0]);
  const [st, setSt] = useState<Statement | null>(null);
  useEffect(() => {
    let alive = true;
    void ApiClient.get<ApiSuccess<{ statement: Statement }>>(`/api/usage/statements?month=${month}`)
      .then((r) => { if (alive) setSt(r?.data?.statement ?? null); })
      .catch(() => { /* 비로그인/오류 — 섹션 미표시 */ });
    return () => { alive = false; };
  }, [month]);
  if (!st) return null;
  const usd = (m: number) => `$${(m / 1_000_000).toFixed(4)}`;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          <span>{t("statementTitle")}</span>
          <div className="flex items-center gap-2">
            <select value={month} onChange={(e) => setMonth(e.target.value)} aria-label={t("statementMonth")}
              className="h-8 rounded-md border border-border bg-surface-2 px-2 text-xs text-fg">
              {months.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <button type="button" className="rounded-md border border-border px-2 py-1 text-xs text-fg hover:bg-surface-2"
              onClick={() => void ApiClient.download(`/api/usage/statements/${month}.csv`, `statement-${month}.csv`)}>
              CSV
            </button>
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="mb-2 text-xs text-muted">{t("statementSubtitle")} · {st.materialized ? t("statementFinal") : t("statementLive")}</p>
        {st.lines.length === 0 ? <p className="text-xs text-muted">{t("statementEmpty")}</p> : (
          <Table>
            <thead><tr><Th>kind</Th><Th>rate_key</Th><Th>unit</Th><Th>{t("statementQty")}</Th><Th>USD</Th></tr></thead>
            <tbody>
              {st.lines.map((l) => (
                <tr key={`${l.kind}|${l.rateKey}|${l.unit}`}>
                  <Td>{l.kind}</Td><Td className="font-mono text-xs">{l.rateKey}</Td><Td>{l.unit}</Td>
                  <Td>{l.quantity.toLocaleString(locale)}</Td>
                  <Td>
                    {usd(l.usdMicros)}
                    {(l.unpricedQuantity ?? 0) > 0 && (
                      <span className="ml-1 text-xs text-muted" title={t("statementUnpricedHint")}>
                        {t("statementUnpriced", { qty: (l.unpricedQuantity ?? 0).toLocaleString(locale) })}
                      </span>
                    )}
                  </Td>
                </tr>
              ))}
              <tr><Td className="font-medium">{t("statementTotal")}</Td><Td></Td><Td></Td><Td></Td><Td className="font-medium">{usd(st.totalUsdMicros)}</Td></tr>
            </tbody>
          </Table>
        )}
        {st.lines.some((l) => (l.unpricedQuantity ?? 0) > 0) && <p className="mt-2 text-xs text-muted">{t("statementUnpricedHint")}</p>}
      </CardContent>
    </Card>
  );
}

type CostGranularity = "day" | "month" | "year";

function CostEstimateSection() {
  const t = useTranslations("usage");
  const locale = toBcp47(useLocale());
  const [data, setData] = useState<CostEstimate | null>(null);
  const [gran, setGran] = useState<CostGranularity>("day");

  useEffect(() => {
    let alive = true;
    void ApiClient.get<ApiSuccess<CostEstimate>>("/api/usage/cost")
      .then((res) => {
        if (alive) setData(res?.data ?? null);
      })
      .catch(() => {
        /* 비로그인/오류 — 섹션 미표시 */
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!data) return null;

  const fmtKrw = (n: number) => `₩${Math.round(n).toLocaleString(locale)}`;
  const fmtUsd = (n: number) => `$${n.toFixed(2)}`;
  // 오늘/이번 달 카드 — 버킷 키(UTC 기준 date_trunc)와 매칭
  const todayKey = new Date().toISOString().slice(0, 10);
  const monthKey = todayKey.slice(0, 7);
  const todayRow = data.day.find((r) => r.period === todayKey);
  const monthRow = data.month.find((r) => r.period === monthKey);
  const rows = [...data[gran]].reverse(); // 최신 우선
  const TABS: Array<{ key: CostGranularity; labelKey: string }> = [
    { key: "day", labelKey: "costTabDay" },
    { key: "month", labelKey: "costTabMonth" },
    { key: "year", labelKey: "costTabYear" },
  ];

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <div>
            <p className="mt-0.5 text-xs text-muted">{t("costSubtitle")}</p>
        </div>
        <div className="flex gap-1">
          {TABS.map(({ key, labelKey }) => (
            <button
              key={key}
              type="button"
              onClick={() => setGran(key)}
              className={cn(
                "rounded-md border px-2.5 py-1 text-xs transition",
                gran === key
                  ? "border-accent! bg-accent-soft text-accent"
                  : "border-border text-muted hover:text-fg",
              )}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-3 gap-4">
          <StatCard label={t("costToday")} value={fmtKrw(todayRow?.costKrw ?? 0)} delta={fmtUsd(todayRow?.costUsd ?? 0)} />
          <StatCard label={t("costMonth")} value={fmtKrw(monthRow?.costKrw ?? 0)} delta={fmtUsd(monthRow?.costUsd ?? 0)} />
          <StatCard label={t("costTotal")} value={fmtKrw(data.total.costKrw)} delta={fmtUsd(data.total.costUsd)} />
        </div>
        {rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">{t("costNoData")}</p>
        ) : (
          <div className="max-h-72 overflow-y-auto">
            <Table>
              <thead>
                <tr>
                  <Th>{t("costColPeriod")}</Th>
                  <Th>{t("costColTokens")}</Th>
                  <Th>{t("costColUsd")}</Th>
                  <Th>{t("costColKrw")}</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.period}>
                    <Td className="font-mono">{r.period}</Td>
                    <Td>{r.tokens.toLocaleString(locale)}</Td>
                    <Td>{fmtUsd(r.costUsd)}</Td>
                    <Td>{fmtKrw(r.costKrw)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
        <p className="text-[11px] text-muted">
          {data.coverage?.since && (
            <>
              {t("costCoverage", { since: data.coverage.since })}
              <br />
            </>
          )}
          {t("costRateNote", {
            input: data.rates.INPUT_USD_PER_1M,
            output: data.rates.OUTPUT_USD_PER_1M,
            ratio: Math.round(data.rates.OUTPUT_RATIO * 100),
            fx: data.rates.USD_KRW,
          })}
        </p>
      </CardContent>
    </Card>
  );
}

/* ── 내 토큰 쿼터 섹션 (per-user, GET /api/usage/quota) ───────
   LLMClient 가 실제 검사하는 llm/user-quota 버킷을 그대로 읽는다.
   quota=null(비인증·KVStore 장애)이면 섹션 미표시. 한도가 없는 창(limit 0)은 쓴 양만 보인다. */
interface QuotaStatus {
  hourly: QuotaWindow & { resetAt: number; granted: number };
  weekly: QuotaWindow & { resetAt: number; granted: number };
}

interface OverageRequest {
  id: string;
  status: "pending" | "approved" | "rejected" | "expired";
  requested_amount: string | number;
  granted_amount: string | number | null;
  window: "hourly" | "weekly" | "monthly";
  created_at: string;
  bucket: string;
}
interface QuotaGrant {
  id: string;
  amount: string | number;
  window: OverageRequest["window"];
  bucket: string;
}

function MyQuotaSection() {
  const t = useTranslations("usage");
  const locale = toBcp47(useLocale());
  const [quota, setQuota] = useState<QuotaStatus | null>(null);
  const [weeklyBucket, setWeeklyBucket] = useState<string>();
  const [requests, setRequests] = useState<OverageRequest[]>([]);
  const [grants, setGrants] = useState<QuotaGrant[]>([]);
  const [requestError, setRequestError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const reload = useCallback(async (signal?: AbortSignal) => {
    const [q, r, g] = await Promise.allSettled([
      ApiClient.get<ApiSuccess<{ quota: QuotaStatus | null; weeklyBucket?: string }>>("/api/usage/quota", { signal }),
      ApiClient.get<ApiSuccess<{ requests: OverageRequest[] }>>("/api/usage/overage-requests", { signal }),
      ApiClient.get<ApiSuccess<{ grants: QuotaGrant[] }>>("/api/usage/grants", { signal }),
    ]);
    if (signal?.aborted) return;
    if (q.status === "fulfilled") {
      setQuota(q.value.data?.quota ?? null);
      setWeeklyBucket(q.value.data?.weeklyBucket);
    }
    if (r.status === "fulfilled") setRequests(r.value.data?.requests ?? []);
    if (g.status === "fulfilled") setGrants(g.value.data?.grants ?? []);
    setHistoryError(r.status === "rejected" || g.status === "rejected");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload]);

  async function requestOverage() {
    if (!quota || submitting) return;
    setSubmitting(true);
    setRequestError(false);
    try {
      // 이미 승인된 추가분을 뺀 기본 한도의 절반 — 승인이 쌓여도 한 번에 청하는 양은 같다
      const amount = Math.max(1, Math.ceil((quota.weekly.limit - quota.weekly.granted) * 0.5));
      const r = await ApiClient.post<ApiSuccess<{ request: OverageRequest | null }>>("/api/usage/overage-requests", { window: "weekly", requestedAmount: amount });
      const request = r.data?.request;
      if (request) setRequests((previous) => [request, ...previous.filter((row) => row.id !== request.id)]);
      await reload();
    } catch {
      setRequestError(true);
    } finally {
      setSubmitting(false);
    }
  }

  if (!quota && !requests.length && !grants.length && !historyError) return null;
  // 시안 "12월 31일에 초기화" — 오늘 · 내일은 "오늘 15:00" · "내일 00:00", 그 뒤는 날짜와 시각(형식은 lib/date-format 한 곳)
  const fmtReset = (ms: number) => t("quotaResetAt", { time: formatDayTime(ms, new Date(), locale) });
  const exceeded = quota?.hourly.remaining === 0 && quota.hourly.limit > 0;
  const pending = requests.some((row) => row.window === "weekly" && row.bucket === weeklyBucket && row.status === "pending");
  const windowLabel = (window: OverageRequest["window"]) => t(`quotaWindow.${window}`);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("quotaTitle")}</CardTitle>
        <p className="mt-0.5 text-xs text-muted">{quota && quota.hourly.limit <= 0 && quota.weekly.limit <= 0 ? t("quotaUnlimitedNote") : t("quotaSubtitle")}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        {quota && quota.hourly.limit > 0 && (
          <QuotaBar
            label={t("quotaHourly")}
            win={quota.hourly}
            locale={locale}
            resetLabel={fmtReset(quota.hourly.resetAt)}
          />
        )}
        {quota && quota.hourly.limit <= 0 && (
          <UnlimitedQuotaLine
            label={t("quotaHourly")}
            used={quota.hourly.used}
            locale={locale}
            unlimitedLabel={t("quotaUnlimited")}
            resetLabel={fmtReset(quota.hourly.resetAt)}
          />
        )}
        {quota && quota.weekly.limit > 0 && (
          <QuotaBar
            label={t("quotaWeekly")}
            win={quota.weekly}
            locale={locale}
            resetLabel={fmtReset(quota.weekly.resetAt)}
          />
        )}
        {quota && quota.weekly.limit <= 0 && (
          <UnlimitedQuotaLine
            label={t("quotaWeekly")}
            used={quota.weekly.used}
            locale={locale}
            unlimitedLabel={t("quotaUnlimited")}
            resetLabel={fmtReset(quota.weekly.resetAt)}
          />
        )}
        {exceeded && (
          <p className="rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
            {t("quotaExceeded")}
          </p>
        )}
        {quota && quota.weekly.limit > 0 && (
          <Button size="sm" variant="outline" disabled={submitting || pending} onClick={() => void requestOverage()}>
            {t(pending ? "quotaRequestPending" : "quotaRequestMore")}
          </Button>
        )}
        {requestError && <p role="alert" className="text-xs text-danger">{t("quotaRequestFailed")}</p>}
        {historyError && <p role="status" className="text-xs text-muted">{t("quotaHistoryFailed")}</p>}
        {!!requests.length && (
          <section>
            <h3 className="mb-2 text-sm font-medium">{t("quotaRequestHistory")}</h3>
            <ul className="divide-y divide-border text-xs">
              {requests.map((row) => (
                <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                  <span>
                    <time dateTime={isoOf(row.created_at)} title={formatFull(row.created_at, locale)}>{formatDay(row.created_at, new Date(), locale)}</time>
                    {" · "}{windowLabel(row.window)} · {fmtNum(Number(row.requested_amount), locale)}
                  </span>
                  <span>{t(`quotaRequestStatus.${row.status}`)}{row.granted_amount !== null && ` · ${fmtNum(Number(row.granted_amount), locale)}`}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {!!grants.length && (
          <section>
            <h3 className="mb-2 text-sm font-medium">{t("quotaGrants")}</h3>
            <ul className="divide-y divide-border text-xs">
              {grants.map((row) => (
                <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                  <span>{windowLabel(row.window)} · {row.bucket}</span>
                  <span>+{fmtNum(Number(row.amount), locale)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </CardContent>
    </Card>
  );
}

export default function UsagePage() {
  const t = useTranslations("usage");
  const locale = toBcp47(useLocale());
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  // 로드 실패(401·네트워크) 표시 — 그전엔 사인파 목업 14일치가 실렌더됐다
  const [loadError, setLoadError] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const usageRes = await ApiClient.get<ApiSuccess<UsageSummary>>("/api/usage");
      setSummary(usageRes?.data ?? null);
      setLoadError(false);
    } catch {
      setSummary(null);
      setLoadError(true);
    } finally {
      setUpdatedAt(new Date());
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  const daily = summary?.daily ?? [];
  const metrics = summary?.requestMetrics;
  const modelUsage = summary?.modelUsage ?? {};
  const modelTotal = Object.values(modelUsage).reduce((a, b) => a + b, 0);
  const maxDailyTokens = Math.max(1, ...daily.map((d) => d.tokens));

  return (
    // 쪽 틀 wide(1120) — 숫자 카드 네 열 · 일별 막대 · 모델별 표가 좁아지지 않게.
    <PageFrame width="wide">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted" title={!loadError && updatedAt ? formatFull(updatedAt, locale) : undefined}>
              {loadError ? t("loadFailed") : t("updatedAt", { time: updatedAt ? formatClock(updatedAt, locale) : "-" })}
            </span>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              <RefreshCw className="h-4 w-4" />
              {t("refresh")}
            </Button>
          </div>
        }
      />

      <PageBody className="space-y-6">
          {loading && !summary ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("loading")}
            </div>
          ) : (
            <>
              {/* 상단 StatCard 4개 */}
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <StatCard
                  label={t("stat.monthTokens")}
                  value={fmtNum(summary?.totalTokens, locale)}
                />
                <StatCard
                  label={t("stat.requests")}
                  value={fmtNum(metrics?.requests, locale)}
                />
                <StatCard
                  label={t("stat.avgLatency")}
                  value={fmtMs(metrics?.avgResponseTime)}
                />
                <StatCard
                  label={t("stat.errors")}
                  value={fmtNum(metrics?.errors, locale)}
                />
              </div>

              {summary && (
                <p className="text-xs text-muted">{t("monthlyCoverage", { from: summary.periodStart, to: summary.periodEnd })}</p>
              )}

              {/* 내 토큰 쿼터 잔여 (per-user, 실제 enforcement 소스) */}
              <MyQuotaSection />
              <StatementSection />

              {/* 가상 비용 환산 (일/월/년) — 상용 API 였다면 얼마 */}
              <details className="rounded-lg border border-border bg-surface px-4 py-3">
                <summary className="cursor-pointer text-sm font-medium text-fg">{t("costTitle")}</summary>
                <div className="mt-3"><CostEstimateSection /></div>
              </details>

              {/* 일별 사용량 추이 (CSS 바 차트) */}
              <Card>
                <CardHeader>
                  <CardTitle>{t("dailyTitle")}</CardTitle>
                </CardHeader>
                <CardContent>
                  {daily.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted">
                      {t("noData")}
                    </p>
                  ) : (
                    <div className="flex h-44 items-end gap-1.5">
                      {daily.map((d) => {
                        const tokens = d.tokens;
                        const pct = Math.max(
                          2,
                          Math.round((tokens / maxDailyTokens) * 100),
                        );
                        return (
                          <div
                            key={d.date}
                            className="group flex h-full flex-1 flex-col items-center justify-end gap-1"
                            title={t("tokenTooltip", { date: d.date, count: fmtNum(tokens, locale) })}
                          >
                            <span className="text-[10px] text-muted opacity-0 transition group-hover:opacity-100">
                              {fmtNum(tokens, locale)}
                            </span>
                            <div
                              className="w-full rounded-t bg-accent/75 transition group-hover:bg-accent"
                              style={{ height: `${pct}%` }}
                            />
                            <span className="font-mono text-[9px] text-muted">
                              {d.date.slice(5)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* 모델별 사용 비중 */}
              <Card>
                <CardHeader>
                  <CardTitle>{t("modelUsageTitle")}</CardTitle>
                </CardHeader>
                <CardContent className="px-0 py-0">
                  {modelTotal === 0 ? (
                    <p className="py-8 text-center text-sm text-muted">
                      {t("noModelData")}
                    </p>
                  ) : (
                    <Table>
                      <thead>
                        <tr>
                          <Th>{t("col.model")}</Th>
                          <Th>{t("col.tokens")}</Th>
                          <Th>{t("col.share")}</Th>
                          <Th className="w-1/3">{t("col.distribution")}</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(modelUsage)
                          .sort((a, b) => b[1] - a[1])
                          .map(([model, tokens]) => {
                            const pct = Math.round((tokens / modelTotal) * 100);
                            return (
                              <tr key={model}>
                                <Td className="font-medium text-fg">{model}</Td>
                                <Td>{fmtNum(tokens, locale)}</Td>
                                <Td>{pct}%</Td>
                                <Td>
                                  <div className="h-2 w-full overflow-hidden rounded-pill bg-surface-2">
                                    <div
                                      className={cn(
                                        "h-full rounded-pill",
                                        modelBar(model),
                                      )}
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                </Td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </Table>
                  )}
                </CardContent>
              </Card>
            </>
          )}
      </PageBody>
    </PageFrame>
  );
}
