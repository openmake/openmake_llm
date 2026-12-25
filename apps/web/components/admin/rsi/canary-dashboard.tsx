"use client";

/**
 * 카나리 — 멈춘 지침, 단계별 지침과 관측 지표(기준선 대비), 범위별 적용량, 강등 내역, 참여자. 열어 두면 주기적으로 다시 읽는다.
 */
import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Button, Card, CardContent, CardHeader, CardTitle, StatusBadge, Table, Td, Th } from "@/components/ui/primitives";
import { CLIENT_TIMING } from "@/lib/config";
import { RSI_LIVE_STEPS, RSI_METRICS_DEFAULT_DAYS, RsiAdminApi, rsiKeys, type RsiConfig, type RsiMetrics } from "@/lib/rsi-admin";
import { candidateHref } from "./candidate-queue";
import { ObservedTable } from "./observed-table";
import { Actor, OriginBadge, PausedBadge, ReasonList, RsiEmpty, RsiQuery, ScopeLabel, StageCause, UntrustedText, useRsiFormat } from "./rsi-ui";

export function CanaryDashboard({ config }: { config: RsiConfig | null | undefined }) {
  const { t, label, canaryLimits } = useRsiFormat();
  const query = useQuery({
    queryKey: rsiKeys.metrics(RSI_METRICS_DEFAULT_DAYS), queryFn: () => RsiAdminApi.metrics(RSI_METRICS_DEFAULT_DAYS),
    staleTime: 0, refetchInterval: CLIENT_TIMING.RSI_CANARY_REFRESH_MS,
  });
  const limits = config?.canary_limits;
  return (
    <div className="space-y-5">
      {config?.enabled && !config.injection_enabled && <p role="status" className="rounded-lg bg-surface-2 px-4 py-3 text-sm text-fg-2">{t("canary.injectionOff")}</p>}
      {limits && (
        <p className="text-xs text-muted">
          {canaryLimits(limits)}
        </p>
      )}
      <RsiQuery query={query}>
        {({ canary, days }) => (
          <>
            <PausedNotice canary={canary} />
            {canary.no_baseline?.map((surface) => <p key={surface} role="status" data-testid="rsi-no-baseline" className="rounded-lg bg-warn-soft px-4 py-3 text-sm text-fg">{t("canary.noBaseline", { surface: label("surfaces", surface) })}</p>)}
            <LiveSteps live={canary.live} />
            <ScopeLoad scopes={canary.scopes} days={days} />
            <Demotions demotions={canary.demotions} days={days} />
            <Participants count={canary.participants} />
          </>
        )}
      </RsiQuery>
    </div>
  );
}

/** 멈춘 지침이 있으면 맨 위에 — 관리자가 재개나 강등을 정할 때까지 아무에게도 실리지 않는다. 지표 화면도 쓴다 */
export function PausedNotice({ canary: { paused, live } }: { canary: RsiMetrics["canary"] }) {
  const { t, int } = useRsiFormat();
  if (paused === 0) return null;
  return (
    <div role="status" data-testid="rsi-paused-notice" className="rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm">
      <p className="font-medium text-danger">{t("paused.notice", { count: int(paused) })}</p>
      <ul className="mt-1 space-y-0.5">
        {live.filter((l) => l.paused_at).map((l) => (
          <li key={l.candidate_id}><Link href={candidateHref(l.candidate_id)} className="text-fg underline hover:text-accent">#{l.candidate_id} <UntrustedText text={l.hypothesis} /></Link></li>
        ))}
      </ul>
    </div>
  );
}

/** 양이 넘치는 범위를 찾는다 — 지침이 적은 범위도 다른 범위의 것과 함께 실리면 넘칠 수 있다 */
function ScopeLoad({ scopes, days }: { scopes: RsiMetrics["canary"]["scopes"]; days: number }) {
  const { t, label, int } = useRsiFormat();
  if (scopes.length === 0) return null;
  /** 이 수를 주지 않는 서버도 있다 */
  const hasTurns = scopes.some((s) => s.turns !== undefined);
  return (
    <Card data-testid="rsi-scopes">
      <CardHeader>
        <CardTitle>{t("canary.scopes", { days })}</CardTitle>
        <p className="mt-0.5 text-xs text-muted">{t("canary.scopesHelp")}</p>
      </CardHeader>
      <CardContent>
        <Table>
          <thead><tr><Th>{t("queue.th.scope")}</Th><Th>{t("queue.surface")}</Th><Th className="whitespace-nowrap text-right">{t("canary.scopeLive")}</Th>{hasTurns && <Th className="whitespace-nowrap text-right">{t("canary.scopeTurns")}</Th>}<Th className="whitespace-nowrap text-right">{t("canary.scopeOverflow")}</Th></tr></thead>
          <tbody>
            {scopes.map((s, i) => (
              <tr key={i}>
                <Td><ScopeLabel scope={s.scope} /></Td>
                <Td className="whitespace-nowrap text-xs">{label("surfaces", s.surface)}</Td>
                <Td className="text-right font-mono text-xs">{int(s.live)}</Td>
                {hasTurns && <Td className="text-right font-mono text-xs">{s.turns === undefined ? "—" : int(s.turns)}</Td>}
                <Td className={`text-right text-xs ${s.crowded ?? s.overflow > 0 ? "font-semibold text-warn" : ""}`}>
                  <span className="font-mono">{int(s.overflow)}</span>
                  {s.crowded && <span className="block whitespace-nowrap">{t("canary.scopeCrowded")}</span>}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </CardContent>
    </Card>
  );
}

function LiveSteps({ live }: { live: RsiMetrics["canary"]["live"] }) {
  const { t, label, date } = useRsiFormat();
  if (live.length === 0) return <RsiEmpty title={t("canary.empty")} hint={t("canary.emptyHint")} />;
  // 아는 단계는 넓은 순서로, 모르는 단계는 뒤에
  const known: readonly string[] = RSI_LIVE_STEPS;
  const steps = [...known, ...new Set(live.map((l) => l.step).filter((s) => !known.includes(s)))];
  return (
    <>
      {steps.map((step) => {
        const items = live.filter((l) => l.step === step);
        if (items.length === 0) return null;
        return (
          <Card key={step} data-step={step}>
            <CardHeader>
              <CardTitle>{label("steps", step)} · {items.length}</CardTitle>
              {known.includes(step) && <p className="mt-0.5 text-xs text-muted">{t(`stepHelp.${step.replace(":", "_")}`)}</p>}
            </CardHeader>
            <CardContent>
              <ObservedTable
                headLabel={t("queue.th.proposal")}
                tailLabel={t("queue.th.expires")}
                rows={items.map((l) => ({
                  id: l.candidate_id, observed: l.observed, outcome: l.paused_at ? "paused" : undefined, tail: date(l.expires_at),
                  head: (
                    <>
                      {l.paused_at && <span className="mb-1 block"><PausedBadge at={l.paused_at} /></span>}
                      <Link href={candidateHref(l.candidate_id)} className="font-medium text-fg hover:text-accent hover:underline"><UntrustedText text={l.hypothesis} /></Link>
                      <span className="mt-0.5 block text-xs text-muted">{label("surfaces", l.surface)} · <ScopeLabel scope={l.scope} /> <OriginBadge origin={l.origin} /></span>
                    </>
                  ),
                }))}
              />
            </CardContent>
          </Card>
        );
      })}
    </>
  );
}

function Demotions({ demotions, days }: { demotions: RsiMetrics["canary"]["demotions"]; days: number }) {
  const { t, label, date } = useRsiFormat();
  return (
    <Card data-testid="rsi-demotions">
      <CardHeader><CardTitle>{t("canary.demotions", { days })}</CardTitle></CardHeader>
      <CardContent>
        {demotions.length === 0 ? <p className="text-xs text-muted">{t("canary.noDemotions")}</p> : (
          <Table>
            <thead><tr><Th>{t("detail.at")}</Th><Th className="whitespace-nowrap">{t("canary.candidate")}</Th><Th>{t("canary.from")}</Th><Th className="whitespace-nowrap">{t("detail.by")}</Th><Th>{t("detail.reason")}</Th></tr></thead>
            <tbody>
              {demotions.map((d, i) => (
                <tr key={i}>
                  <Td className="whitespace-nowrap text-xs">{date(d.at)}</Td>
                  <Td className="text-xs"><Link href={candidateHref(d.candidate_id)} className="text-accent hover:underline">#{d.candidate_id}</Link></Td>
                  <Td className="whitespace-nowrap text-xs">{label("steps", d.from)}</Td>
                  <Td className="min-w-16 text-xs">{d.by?.startsWith("system:") ? <StatusBadge tone="warning" label={<Actor by={d.by} />} /> : <Actor by={d.by} />}</Td>
                  <Td className="min-w-48 text-xs"><StageCause {...d}><ReasonList codes={d.reasons} />{d.note && <UntrustedText text={d.note} />}</StageCause></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/** 참여자 이름은 펼칠 때만 읽는다 */
function Participants({ count }: { count: number }) {
  const { t, int, date } = useRsiFormat();
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey: rsiKeys.participants, queryFn: RsiAdminApi.participants, staleTime: 0, enabled: open });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          <span>{t("canary.participants", { count: int(count) })}</span>
          {count > 0 && <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{t(open ? "canary.hideParticipants" : "canary.showParticipants")}</Button>}
        </CardTitle>
        <p className="mt-0.5 text-xs text-muted">{t("canary.participantsHelp")}</p>
      </CardHeader>
      {open && (
        <CardContent>
          <RsiQuery query={query}>
            {({ participants }) => (
              <Table>
                <thead><tr><Th>{t("canary.user")}</Th><Th>{t("canary.optedInAt")}</Th></tr></thead>
                <tbody>
                  {participants.map((p) => (
                    <tr key={p.user_id}><Td className="text-xs"><UntrustedText text={p.username || p.user_id} /></Td><Td className="whitespace-nowrap text-xs">{date(p.opted_in_at)}</Td></tr>
                  ))}
                </tbody>
              </Table>
            )}
          </RsiQuery>
        </CardContent>
      )}
    </Card>
  );
}
