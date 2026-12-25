"use client";

/**
 * 지표 — 승격률, 거부 사유, 평가 비용, 사람의 부담(제안 수·승인 소요), 만료·강등. 나눌 것이 없는 비율은 0 이 아니라 "—" 다.
 */
import { useState } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, NativeSelect, StatCard, Table, Td, Th } from "@/components/ui/primitives";
import { RSI_METRICS_DAYS, RSI_METRICS_DEFAULT_DAYS, RsiAdminApi, rsiKeys, type RsiMetrics } from "@/lib/rsi-admin";
import { PausedNotice } from "./canary-dashboard";
import { candidateHref } from "./candidate-queue";
import { RsiFact, RsiQuery, UntrustedText, useRsiFormat } from "./rsi-ui";

export function MetricsView() {
  const { t } = useRsiFormat();
  const [days, setDays] = useState<number>(RSI_METRICS_DEFAULT_DAYS);
  const query = useQuery({ queryKey: rsiKeys.metrics(days), queryFn: () => RsiAdminApi.metrics(days), staleTime: 0, placeholderData: keepPreviousData });
  return (
    <div className="space-y-5">
      <NativeSelect className="w-auto" aria-label={t("metrics.period")} value={days} onChange={(e) => setDays(Number(e.target.value))}>
        {RSI_METRICS_DAYS.map((d) => <option key={d} value={d}>{t("metrics.days", { days: d })}</option>)}
      </NativeSelect>
      <RsiQuery query={query}>{(data) => <Metrics data={data} />}</RsiQuery>
    </div>
  );
}

function Metrics({ data }: { data: RsiMetrics }) {
  const { t, label, reason, int, dec, tokens, pct, points, date } = useRsiFormat();
  const { candidates, rejections, evaluation, load, last_cycle: cycle, expiry, notice } = data;
  return (
    <>
      <PausedNotice canary={data.canary} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="rsi-stats">
        <StatCard label={t("metrics.promotionRate")} value={pct(candidates.promotion_rate)} />
        <StatCard label={t("metrics.tokensPerApproval")} value={tokens(evaluation.tokens_per_approval)} />
        <StatCard label={t("metrics.proposalsPerTask")} value={dec(load.proposals_per_task, 3)} />
        <StatCard label={t("metrics.decisionHours")} value={typeof load.decision_hours_median === "number" ? t("metrics.hours", { hours: dec(load.decision_hours_median, 1) }) : "—"} />
        <StatCard label={t("metrics.expired")} value={int(expiry.expired)} />
        <StatCard label={t("metrics.demoted")} value={int(expiry.demoted)} />
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>{t("metrics.flow")}</CardTitle></CardHeader>
          <CardContent>
            <dl>
              <RsiFact name={t("metrics.proposed")}>{int(candidates.proposed)}{(candidates.manual ?? 0) > 0 && <span className="text-xs text-muted"> {t("metrics.manual", { count: int(candidates.manual) })}</span>}</RsiFact>
              <RsiFact name={t("metrics.judged")}>{int(candidates.judged)}</RsiFact>
              <RsiFact name={t("metrics.approved")}>{int(candidates.approved)}{(candidates.self_approved ?? 0) > 0 && <span className="text-xs text-warn"> {t("metrics.selfApproved", { count: int(candidates.self_approved) })}</span>}</RsiFact>
              <RsiFact name={t("metrics.waiting")}>{int(load.waiting)}</RsiFact>
              {typeof load.open_suggestions === "number" && <RsiFact name={t("metrics.openSuggestions")}><Link href="/admin/rsi?view=suggestions" className="text-accent hover:underline">{int(load.open_suggestions)}</Link></RsiFact>}
              {typeof load.open_issues === "number" && <RsiFact name={t("metrics.openIssues")}><Link href="/admin/rsi?view=issues" className="text-accent hover:underline">{int(load.open_issues)}</Link></RsiFact>}
              {notice && <RsiFact name={t("metrics.noticeSeen")}>{t("metrics.noticeSeenOf", { seen: int(notice.seen), total: int(notice.total_active) })}</RsiFact>}
              {typeof notice?.collecting === "number" && <RsiFact name={t("metrics.noticeCollecting")}>{t("metrics.noticeSeenOf", { seen: int(notice.collecting), total: int(notice.seen) })}</RsiFact>}
              <RsiFact name={t("metrics.finishedTasks")}>{int(load.finished_tasks)}</RsiFact>
              <RsiFact name={t("metrics.evaluationRuns")}>{int(evaluation.runs)}</RsiFact>
              <RsiFact name={t("metrics.evaluationTokens")}>{tokens(evaluation.spent_tokens)}</RsiFact>
              <RsiFact name={t("evaluation.fixBreak")}>{int(evaluation.fixes)} / {int(evaluation.breaks)}</RsiFact>
              <RsiFact name={t("metrics.autoDemoted")}>{int(expiry.auto_demoted)}</RsiFact>
            </dl>
          </CardContent>
        </Card>
        <Card data-testid="rsi-rejections">
          <CardHeader><CardTitle>{t("metrics.rejections", { count: rejections.total })}</CardTitle></CardHeader>
          <CardContent>
            {rejections.total === 0 ? <p className="text-xs text-muted">{t("metrics.noRejections")}</p> : (
              <>
                <p className="mb-2 text-xs text-muted">
                  {Object.entries(rejections.by_stage).filter(([, count]) => count > 0).map(([stage, count]) => `${label("rejectionStages", stage)} ${int(count)}`).join(" · ")}
                </p>
                <Table>
                  <thead><tr><Th>{t("detail.reason")}</Th><Th className="text-right">{t("detail.count")}</Th></tr></thead>
                  <tbody>{rejections.by_reason.map((r) => <tr key={r.reason}><Td className="text-xs"><UntrustedText text={reason(r.reason)} /></Td><Td className="text-right font-mono text-xs">{int(r.count)}</Td></tr>)}</tbody>
                </Table>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>{t("metrics.sealedTrend")}</CardTitle></CardHeader>
        <CardContent>
          {evaluation.sealed_trend.length === 0 ? <p className="text-xs text-muted">{t("evaluation.empty")}</p> : (
            <Table>
              <thead><tr><Th>{t("evaluation.completedAt")}</Th><Th>{t("canary.candidate")}</Th><Th className="text-right">{t("evaluation.meanDiff")}</Th><Th className="text-right">{t("evaluation.interval")}</Th></tr></thead>
              <tbody>
                {evaluation.sealed_trend.map((s, i) => (
                  <tr key={i}>
                    <Td className="whitespace-nowrap text-xs">{date(s.completed_at)}</Td>
                    <Td className="text-xs"><Link href={candidateHref(s.candidate_id)} className="text-accent hover:underline">#{s.candidate_id}</Link></Td>
                    <Td className="text-right font-mono text-xs">{points(s.mean_diff)}</Td>
                    <Td className="text-right font-mono text-xs">{t("range", { low: points(s.ci_low), high: points(s.ci_high) })}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>{t("metrics.expiring")}</CardTitle></CardHeader>
        <CardContent>
          {expiry.expiring.length === 0 ? <p className="text-xs text-muted">{t("metrics.noExpiring")}</p> : (
            <Table>
              <thead><tr><Th>{t("canary.candidate")}</Th><Th>{t("detail.step")}</Th><Th>{t("detail.expires")}</Th><Th>{t("metrics.reevaluated")}</Th></tr></thead>
              <tbody>
                {expiry.expiring.map((x) => (
                  <tr key={x.candidate_id}>
                    <Td className="text-xs"><Link href={candidateHref(x.candidate_id)} className="text-accent hover:underline">#{x.candidate_id}</Link></Td>
                    <Td className="text-xs">{label("steps", x.step)}</Td>
                    <Td className="whitespace-nowrap text-xs">{date(x.expires_at)}</Td>
                    <Td className="text-xs">{t(x.reevaluated ? "metrics.reevaluatedYes" : "metrics.reevaluatedNo")}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="flex flex-wrap items-center justify-between gap-2"><span>{t("metrics.lastCycle")}</span><Link href="/admin/rsi?view=cycles" className="text-xs font-medium text-accent hover:underline">{t("cycles.recent")}</Link></CardTitle></CardHeader>
        <CardContent>
          {!cycle ? <p className="text-xs text-muted">{t("metrics.noCycle")}</p> : (
            <dl>
              <RsiFact name={t("evaluation.status")}>#{cycle.id} · {label("cycleStatuses", cycle.status)} · {label("cycleTriggers", cycle.trigger)}</RsiFact>
              <RsiFact name={t("metrics.cycleTokens")}>{int(cycle.tokens_used)} / {int(cycle.budget_tokens)}</RsiFact>
              <RsiFact name={t("metrics.cycleStarted")}>{date(cycle.started_at)}</RsiFact>
              <RsiFact name={t("evaluation.completedAt")}>{date(cycle.completed_at)}</RsiFact>
            </dl>
          )}
        </CardContent>
      </Card>
    </>
  );
}
