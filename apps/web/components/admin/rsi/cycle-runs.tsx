"use client";

/**
 * 제안 사이클 — 예산 상한을 적어 직접 돌리고, 최근 실행과 멈춘 까닭을 본다.
 */
import { useEffect, useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, StatusBadge, type StatusTone } from "@/components/ui/primitives";
import { CLIENT_TIMING } from "@/lib/config";
import { useErrorText } from "@/lib/error-text";
import { RSI_METRICS_DEFAULT_DAYS, RsiAdminApi, rsiKeys, type RsiConfig, type RsiCycle } from "@/lib/rsi-admin";
import { notify } from "@/lib/toast";
import { RsiEmpty, RsiFact, RsiQuery, UntrustedText, useRsiFormat } from "./rsi-ui";

const RUNNING = "running";
const SAME_MODEL = "same_model_critic";
const MINUTE_MS = 60_000;
const TONE: Record<string, StatusTone> = { [RUNNING]: "accent", completed: "success", failed: "danger" };

export function CycleRuns({ config }: { config: RsiConfig | null | undefined }) {
  const metrics = useQuery({ queryKey: rsiKeys.metrics(RSI_METRICS_DEFAULT_DAYS), queryFn: () => RsiAdminApi.metrics(RSI_METRICS_DEFAULT_DAYS), staleTime: 0 });
  return (
    <div className="space-y-5">
      <RsiQuery query={metrics}>
        {({ cycle_blocked }) => (
          <>
            {config && <RunCard max={config.cycle_budget_tokens} blocked={cycle_blocked ?? (config.enabled ? null : "disabled")} />}
            <RecentCycles />
          </>
        )}
      </RsiQuery>
    </div>
  );
}

function RunCard({ max, blocked }: { max: number; blocked: string | null }) {
  const { t, label, int } = useRsiFormat();
  const errorText = useErrorText();
  const client = useQueryClient();
  const id = useId();
  const [budget, setBudget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tokens = Number(budget);
  const valid = budget.trim() !== "" && Number.isInteger(tokens) && tokens >= 1 && tokens <= max;
  const invalid = budget.trim() !== "" && !valid;

  const run = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy || blocked) return;
    setBusy(true);
    setError(null);
    try {
      const started = await RsiAdminApi.runCycle(tokens);
      notify({ tone: "success", message: t("cycles.started", { id: started }) });
      setBudget("");
    } catch (err) {
      // 이미 도는 것이 있거나 모델 배정에 막혔으면 서버가 까닭을 문장으로 준다
      setError(errorText(err, t("dialog.failed")) || t("dialog.failed"));
    } finally {
      setBusy(false);
    }
    await client.invalidateQueries({ queryKey: rsiKeys.all });
  };

  return (
    <Card data-testid="rsi-cycle-run">
      <CardHeader>
        <CardTitle>{t("cycles.run")}</CardTitle>
        <p className="mt-0.5 text-xs text-muted">{t("cycles.runHelp")}</p>
      </CardHeader>
      <CardContent>
        {blocked && (
          <p role="status" className="mb-3 break-words rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
            <UntrustedText text={label("cycleBlocked", blocked)} /> {blocked === SAME_MODEL && <Link href="/admin/model-roles" className="font-medium underline">{t("cycles.openModelRoles")}</Link>}
          </p>
        )}
        <form onSubmit={(e) => void run(e)} className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-[0_1_16rem]">
            <label htmlFor={id} className="block text-xs font-medium text-fg">{t("cycles.budget")}</label>
            <Input id={id} type="number" inputMode="numeric" min={1} max={max} step={1} required className="mt-1.5" value={budget}
              disabled={busy || blocked !== null} aria-invalid={invalid || undefined} aria-describedby={`${id}-hint`} onChange={(e) => setBudget(e.target.value)} />
          </div>
          <Button type="submit" disabled={!valid || busy || blocked !== null} className="pointer-coarse:h-11">
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {t("cycles.start")}
          </Button>
        </form>
        <p id={`${id}-hint`} className={invalid ? "mt-1.5 text-xs text-danger" : "mt-1.5 text-xs text-muted"}>{t("cycles.budgetHint", { max: int(max) })}</p>
        {error && <p role="alert" className="mt-3 break-words text-sm text-danger">{error}</p>}
      </CardContent>
    </Card>
  );
}

const runningIn = (data: { cycles: RsiCycle[] } | null | undefined): string | null => data?.cycles.find((c) => c.status === RUNNING)?.id ?? null;

function RecentCycles() {
  const { t, int } = useRsiFormat();
  /** 상한까지 지켜봐도 끝나지 않아 그만 묻는 사이클 — 새 사이클이 돌면 다시 묻는다 */
  const [givenUp, setGivenUp] = useState<string | null>(null);
  const query = useQuery({
    queryKey: rsiKeys.cycles, queryFn: RsiAdminApi.cycles, staleTime: 0,
    refetchInterval: ({ state }) => { const id = runningIn(state.data); return id !== null && id !== givenUp ? CLIENT_TIMING.RSI_CYCLE_POLL_MS : false; },
  });
  const running = runningIn(query.data);
  const stopped = running !== null && running === givenUp;
  useEffect(() => {
    if (running === null || stopped) return;
    const timer = setTimeout(() => setGivenUp(running), CLIENT_TIMING.RSI_CYCLE_POLL_MAX_MS);
    return () => clearTimeout(timer);
  }, [running, stopped]);
  const watchAgain = () => { setGivenUp(null); void query.refetch(); };
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold text-fg">{t("cycles.recent")}</h3>
      {stopped && (
        <div role="status" data-testid="rsi-cycle-poll-stopped" className="flex flex-wrap items-center gap-3 rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
          <span className="min-w-0">{t("cycles.pollStopped", { minutes: int(Math.ceil(CLIENT_TIMING.RSI_CYCLE_POLL_MAX_MS / MINUTE_MS)) })}</span>
          <Button size="sm" variant="outline" onClick={watchAgain}>{t("cycles.checkAgain")}</Button>
        </div>
      )}
      <RsiQuery query={query}>
        {({ cycles }) => cycles.length === 0
          ? <RsiEmpty title={t("metrics.noCycle")} hint={t("queue.emptyHint")} />
          : <>{cycles.map((c) => <CycleCard key={c.id} cycle={c} />)}</>}
      </RsiQuery>
    </section>
  );
}

function CycleCard({ cycle: c }: { cycle: RsiCycle }) {
  const { t, label, int, date } = useRsiFormat();
  const { rubrics, proposals, sleep, issues, error, proposals_blocked, critic_independent, failed_rubrics } = c.result;
  const skipped = [rubrics, proposals, sleep, issues].reduce((sum, stage) => sum + (stage?.skipped_for_budget ?? 0), 0);
  const tidied = Object.entries(sleep?.suggested ?? {}).filter(([, n]) => n > 0);
  const notes = [
    error && label("cycleErrors", error),
    proposals_blocked && label("cycleBlocked", proposals_blocked),
    skipped > 0 && t("cycles.skipped", { count: int(skipped) }),
    failed_rubrics.length > 0 && t("cycles.failedRubrics", { ids: failed_rubrics.map((id) => `#${id}`).join(", ") }),
    critic_independent === false && t("cycles.sameModel"),
  ].filter((n): n is string => Boolean(n));
  return (
    <Card data-cycle={c.id}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span>#{c.id} · {label("cycleTriggers", c.trigger)}</span>
          <StatusBadge tone={TONE[c.status] ?? "neutral"} label={label("cycleStatuses", c.status)} />
        </CardTitle>
      </CardHeader>
      <CardContent>
        {notes.length > 0 && <ul data-testid="rsi-cycle-notes" className="mb-3 list-disc space-y-0.5 rounded-md bg-warn-soft py-2 pl-7 pr-3 text-xs text-warn">{notes.map((n) => <li key={n}><UntrustedText text={n} /></li>)}</ul>}
        <dl>
          <RsiFact name={t("metrics.cycleStarted")}>{date(c.started_at)}</RsiFact>
          <RsiFact name={t("evaluation.completedAt")}>{date(c.completed_at)}</RsiFact>
          <RsiFact name={t("metrics.cycleTokens")}>{int(c.tokens_used)} / {int(c.budget_tokens)}</RsiFact>
          {rubrics && <Stage name={t("cycles.rubrics")} made={rubrics.saved} rejected={rubrics.rejected} />}
          {proposals && <Stage name={t("cycles.proposals")} made={proposals.saved} rejected={proposals.rejected} />}
          {sleep && <Stage name={t("views.suggestions")} view="suggestions" made={tidied.reduce((sum, [, n]) => sum + n, 0)} detail={tidied.map(([kind, n]) => `${label("suggestions.kinds", kind)} ${int(n)}`).join(" · ")} rejected={sleep.rejected} />}
          {issues && <Stage name={t("views.issues")} view="issues" made={issues.suggested} rejected={issues.rejected} />}
        </dl>
      </CardContent>
    </Card>
  );
}

/** 한 단계가 만든 수와 버린 까닭. `view` 는 만든 것을 보고 정하는 보기다 */
function Stage({ name, made, detail, rejected, view }: { name: string; made: number; detail?: string; rejected: Record<string, number> | undefined; view?: "suggestions" | "issues" }) {
  const { t, int, reason } = useRsiFormat();
  const total = t("cycles.saved", { count: int(made) });
  const dropped = Object.entries(rejected ?? {}).sort(([, a], [, b]) => b - a);
  return (
    <RsiFact name={name}>
      <span className="block sm:text-right">{view && made > 0 ? <Link href={`/admin/rsi?view=${view}`} className="text-accent hover:underline">{total}</Link> : total}</span>
      {detail && <span className="block text-xs text-muted sm:text-right">{detail}</span>}
      {dropped.length > 0 && <span className="block text-xs text-muted sm:text-right">{t("cycles.dropped")}: <UntrustedText text={dropped.map(([code, count]) => `${reason(code)} ${int(count)}`).join(" · ")} /></span>}
    </RsiFact>
  );
}
