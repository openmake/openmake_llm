"use client";

/**
 * /admin/rsi — 자기 개선(RSI) 관리: 후보 큐와 승인, 루브릭 검토, 정리 제안과 이슈 초안, 제안 사이클, 카나리, 지표, 계보, 설정.
 * 요청·응답은 lib/rsi-admin 에만 있다. 보기와 고른 후보는 주소(`?view=`·`?candidate=`)에 두고, 큐 말고는 열 때 내려받는다.
 * RSI 가 꺼져 있어도 읽기 경로는 빈 값을 준다 — 꺼져 있다고 알리고 화면은 그대로 둔다.
 */
import { lazy, Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Power, RefreshCw } from "lucide-react";
import { Button, PageBody, PageHeader } from "@/components/ui/primitives";
import { AdminTabs } from "@/components/hub-tabs";
import { CandidateQueue } from "@/components/admin/rsi/candidate-queue";
import { useDecisionDeadlines } from "@/components/admin/rsi/deciding";
import { KillSwitchCard } from "@/components/admin/rsi/kill-switch-card";
import { RsiLoading } from "@/components/admin/rsi/rsi-ui";
import { SameModelNotice } from "@/components/admin/rsi/same-model-notice";
import { UnseenEvents } from "@/components/admin/rsi/unseen-events";
import { RsiAdminApi, rsiKeys, type RsiCandidateFilter } from "@/lib/rsi-admin";
import { cn } from "@/lib/utils";

const CandidateDetail = lazy(() => import("@/components/admin/rsi/candidate-detail").then((m) => ({ default: m.CandidateDetail })));
const RubricReview = lazy(() => import("@/components/admin/rsi/rubric-review").then((m) => ({ default: m.RubricReview })));
const SuggestionsView = lazy(() => import("@/components/admin/rsi/suggestions-view").then((m) => ({ default: m.SuggestionsView })));
const IssueDraftsView = lazy(() => import("@/components/admin/rsi/suggestions-view").then((m) => ({ default: m.IssueDraftsView })));
const CycleRuns = lazy(() => import("@/components/admin/rsi/cycle-runs").then((m) => ({ default: m.CycleRuns })));
const CanaryDashboard = lazy(() => import("@/components/admin/rsi/canary-dashboard").then((m) => ({ default: m.CanaryDashboard })));
const MetricsView = lazy(() => import("@/components/admin/rsi/metrics-view").then((m) => ({ default: m.MetricsView })));
const LineageView = lazy(() => import("@/components/admin/rsi/lineage-view").then((m) => ({ default: m.LineageView })));
const SettingsView = lazy(() => import("@/components/admin/rsi/settings-view").then((m) => ({ default: m.SettingsView })));

const VIEWS = ["queue", "rubrics", "suggestions", "issues", "cycles", "canary", "metrics", "lineage", "settings"] as const;
type View = (typeof VIEWS)[number];
/** 두 보기가 처음에 읽는 것 — 결정을 기다리는 제안 */
const OPEN = "open";

export default function AdminRsiPage() {
  return <Suspense fallback={<RsiLoading />}><RsiScreen /></Suspense>;
}

function RsiScreen() {
  const t = useTranslations("adminRsi");
  const params = useSearchParams();
  const client = useQueryClient();
  const fetching = useIsFetching({ queryKey: rsiKeys.all }) > 0;
  useDecisionDeadlines();
  const candidate = params?.get("candidate") ?? null;
  const asked = params?.get("view");
  const view: View = VIEWS.find((v) => v === asked) ?? "queue";
  // 상세에 다녀와도 거른 조건이 남게 여기에 둔다
  const [filter, setFilter] = useState<RsiCandidateFilter>({});
  // 상세에서 목록으로 돌아올 때만 쓴다 — 다른 보기에 다녀오면 잊는다
  const [opened, setOpened] = useState<string | null>(null);
  const viewed = view === "queue" ? candidate ?? opened : null;
  if (viewed !== opened) setOpened(viewed);
  const config = useQuery({ queryKey: rsiKeys.config, queryFn: RsiAdminApi.config, staleTime: 0 });
  const killSwitch = useQuery({ queryKey: rsiKeys.killSwitch, queryFn: RsiAdminApi.killSwitch, staleTime: 0 });
  // 이 경로가 없는 서버(null)면 보기를 숨긴다. 있으면 기다리는 수를 이름 옆에 적는다
  const waiting = {
    suggestions: useQuery({ queryKey: rsiKeys.suggestions(OPEN), queryFn: () => RsiAdminApi.suggestions(OPEN), staleTime: 0 }).data,
    issues: useQuery({ queryKey: rsiKeys.issueDrafts(OPEN), queryFn: () => RsiAdminApi.issueDrafts(OPEN), staleTime: 0 }).data,
  };
  const waitingIn = (v: View) => (v === "suggestions" || v === "issues" ? waiting[v] : undefined);

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Button variant="outline" size="sm" disabled={fetching} onClick={() => void client.invalidateQueries({ queryKey: rsiKeys.all })}>
            <RefreshCw className={cn("h-3.5 w-3.5", fetching && "animate-spin")} aria-hidden /> {t("refresh")}
          </Button>
        }
      />
      <AdminTabs />
      <PageBody className="space-y-5">
        <UnseenEvents />
        <KillSwitchCard query={killSwitch} config={config.data} />
        {config.data?.enabled === false && (
          <div role="status" data-testid="rsi-off" className="flex items-start gap-2 rounded-lg bg-surface-2 px-4 py-3 text-sm text-fg-2">
            <Power className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
            <p>{t("offNotice")} <Link href="/admin/system-settings" className="font-medium text-accent hover:underline">{t("openSystemSettings")}</Link></p>
          </div>
        )}
        {/* 사이클이 켜져 있으면 사이클 보기의 실행 카드가 같은 말을 한다 */}
        {!(view === "cycles" && config.data?.cycle_enabled) && <SameModelNotice />}
        <nav aria-label={t("viewsLabel")} className="flex w-fit max-w-full flex-wrap gap-0.5 rounded-lg border border-border bg-surface p-0.5">
          {VIEWS.filter((v) => waitingIn(v) !== null).map((v) => (
            <Link key={v} href={v === "queue" ? "/admin/rsi" : `/admin/rsi?view=${v}`} aria-current={v === view && !candidate ? "page" : undefined}
              className={cn("whitespace-nowrap rounded-md px-3 py-1.5 text-[13px] font-medium pointer-coarse:py-3", v === view ? "bg-surface-3 text-fg" : "text-muted hover:text-fg")}>
              {t(`views.${v}`)}
              {(waitingIn(v)?.suggestions.length ?? 0) > 0 && <span className="ml-1.5 rounded-full bg-accent-soft px-1.5 py-0.5 text-xs text-accent">{waitingIn(v)!.suggestions.length}</span>}
            </Link>
          ))}
        </nav>
        <Suspense fallback={<RsiLoading />}>
          {view === "queue" && (candidate ? <CandidateDetail key={candidate} id={candidate} /> : <CandidateQueue filter={filter} onFilter={setFilter} returnTo={opened} />)}
          {view === "rubrics" && <RubricReview />}
          {view === "suggestions" && <SuggestionsView />}
          {view === "issues" && <IssueDraftsView />}
          {view === "cycles" && <CycleRuns config={config.data} />}
          {view === "canary" && <CanaryDashboard config={config.data} />}
          {view === "metrics" && <MetricsView />}
          {view === "lineage" && <LineageView />}
          {view === "settings" && <SettingsView query={config} />}
        </Suspense>
      </PageBody>
    </>
  );
}
