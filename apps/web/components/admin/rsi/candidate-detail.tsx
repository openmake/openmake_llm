"use client";

/**
 * 후보 상세 — 승인에 필요한 것을 한 화면에: 증거 → 루브릭 → 더해지는 글 → 평가, 옆에 결정·게이트 여섯 조건·범위·만료일.
 * 승인한 뒤에는 넓힐지 내릴지를 가르는 적용 기록(관측·단계 변경)이 맨 위로 온다.
 * 글은 모두 `UntrustedText` 로 그린다.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, Table, Td, Th } from "@/components/ui/primitives";
import { RSI_GATE_CONDITIONS, RsiAdminApi, rsiKeys, type RsiCandidateDetail, type RsiGate } from "@/lib/rsi-admin";
import { CandidateActions } from "./candidate-actions";
import { EvaluationSection } from "./evaluation-section";
import { ObservedTable } from "./observed-table";
import { Actor, CandidateStatusBadge, ReasonList, RsiEmpty, RsiFact, RsiQuery, ScopeLabel, UntrustedText, useRsiFormat, VerdictBadge } from "./rsi-ui";

export function CandidateDetail({ id }: { id: string }) {
  const { t } = useRsiFormat();
  const query = useQuery({ queryKey: rsiKeys.candidate(id), queryFn: () => RsiAdminApi.candidate(id), staleTime: 0 });
  return (
    <div className="space-y-4">
      <Link href="/admin/rsi" className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> {t("detail.back")}
      </Link>
      <RsiQuery query={query} missing={<RsiEmpty title={t("detail.notFound")} hint={t("detail.notFoundHint")} />}>
        {(detail) => <Detail detail={detail} />}
      </RsiQuery>
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader><CardTitle className="flex flex-wrap items-center justify-between gap-2"><span>{title}</span>{aside}</CardTitle></CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Detail({ detail }: { detail: RsiCandidateDetail }) {
  const { t, label, date } = useRsiFormat();
  const { candidate: c, rubric, evaluations, gate, promotion, rejection } = detail;
  return (
    <>
      <header>
        <h2 className="text-lg font-semibold leading-snug text-fg"><UntrustedText text={c.hypothesis} /></h2>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
          <CandidateStatusBadge status={c.status} /> <span>{label("kinds", c.kind)} · {label("surfaces", c.surface)} · #{c.id}</span>
        </div>
      </header>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-5">
          {rejection && (
            <Section title={t("detail.rejection")}>
              <p className="text-sm text-fg">{label("rejectionStages", rejection.stage)} · {date(rejection.created_at)}</p>
              <ReasonList codes={rejection.reasons} />
              {rejection.note && <p className="mt-2 text-sm"><UntrustedText text={rejection.note} /></p>}
            </Section>
          )}
          {promotion && (
            <Section title={t("detail.promotion")}>
              {promotion.observed
                ? <ObservedTable rows={[{ id: promotion.id, observed: promotion.observed }]} />
                : <p className="text-xs text-muted">{t("canary.notObserved")}</p>}
              <h4 className="mt-4 text-xs font-medium text-muted">{t("detail.history")}</h4>
              <Table>
                <thead><tr><Th>{t("detail.at")}</Th><Th>{t("detail.step")}</Th><Th>{t("detail.by")}</Th><Th>{t("detail.reason")}</Th></tr></thead>
                <tbody>
                  {promotion.history.map((h, i) => (
                    <tr key={i}>
                      <Td className="whitespace-nowrap text-xs">{date(h.at)}</Td>
                      <Td className="whitespace-nowrap text-xs">{label("steps", h.step)}</Td>
                      <Td className="text-xs"><Actor by={h.by} /></Td>
                      <Td className="text-xs">{h.reason ? <UntrustedText text={h.reason} /> : "—"}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Section>
          )}
          <EvidenceSection detail={detail} />
          <Section title={t("detail.rubric")}>
            {rubric ? (
              <dl className="space-y-3 text-sm">
                {(["behavior", "context", "boundary"] as const).map((field) => (
                  <div key={field}>
                    <dt className="text-xs font-medium text-muted">{t(`detail.${field}`)}</dt>
                    <dd className="mt-0.5 text-fg"><UntrustedText text={rubric[field]} /></dd>
                  </div>
                ))}
                <div>
                  <dt className="text-xs font-medium text-muted">{t("detail.counterexamples")}</dt>
                  <dd className="mt-0.5 text-fg"><ul className="list-disc space-y-1 pl-5">{rubric.counterexamples.map((x, i) => <li key={i}><UntrustedText text={x} /></li>)}</ul></dd>
                </div>
              </dl>
            ) : <p className="text-xs text-muted">{t("detail.noRubric")}</p>}
          </Section>
          <DiffSection detail={detail} />
          <EvaluationSection evaluations={evaluations} />
        </div>
        <div className="min-w-0 space-y-5">
          <CandidateActions detail={detail} />
          <Section title={t("detail.applies")}>
            <dl>
              <RsiFact name={t("detail.scope")}><ScopeLabel scope={c.scope} /></RsiFact>
              <RsiFact name={t("detail.surface")}>{label("surfaces", c.surface)}</RsiFact>
              {c.target && <RsiFact name={t("detail.target")}><UntrustedText text={c.target} className="font-mono text-xs" /></RsiFact>}
              <RsiFact name={t("detail.step")}>{c.step ? label("steps", c.step) : t("detail.notApplied")}</RsiFact>
              <RsiFact name={t("detail.expires")}>{date(c.expires_at)}</RsiFact>
            </dl>
          </Section>
          <GateSection gate={gate} />
          <LineageFacts detail={detail} />
        </div>
      </div>
    </>
  );
}

function EvidenceSection({ detail: { evidence } }: { detail: RsiCandidateDetail }) {
  const { t, label, int, date } = useRsiFormat();
  return (
    <Section title={t("detail.evidence")}>
      {!evidence || evidence.total === 0 ? <p className="text-xs text-muted">{t("detail.noEvidence")}</p> : (
        <>
          <p className="text-sm text-fg">{t("detail.evidenceSummary", { total: int(evidence.total), users: int(evidence.users) })}</p>
          <p className="mb-2 text-xs text-muted">{date(evidence.first_at)} – {date(evidence.last_at)} · {t("detail.evidenceMasked")}</p>
          <Table>
            <thead><tr><Th className="whitespace-nowrap">{t("detail.signal")}</Th><Th className="whitespace-nowrap">{t("detail.outcome")}</Th><Th>{t("detail.signalDetail")}</Th><Th className="whitespace-nowrap text-right">{t("detail.count")}</Th></tr></thead>
            <tbody>
              {evidence.kinds.map((k, i) => (
                <tr key={i}>
                  <Td className="whitespace-nowrap text-xs">{label("signals", k.signal_type)}</Td>
                  <Td className="whitespace-nowrap text-xs">{label("outcomes", k.outcome)}</Td>
                  <Td className="text-xs"><UntrustedText className="font-mono" text={Object.entries(k.detail ?? {}).map(([name, v]) => `${name}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(" ") || "—"} /></Td>
                  <Td className="text-right font-mono text-xs">{int(k.count)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
    </Section>
  );
}

function DiffLines({ sign, text }: { sign: "+" | "-"; text: string }) {
  const added = sign === "+";
  return (
    <div data-diff={added ? "added" : "removed"} className={added ? "bg-success-soft" : "bg-danger-soft"}>
      {text.split("\n").map((line, i) => (
        <div key={i} className="flex gap-2 px-3 py-0.5">
          <span aria-hidden className={added ? "select-none text-success" : "select-none text-danger"}>{sign}</span>
          <UntrustedText text={line} className="min-w-0 text-fg" />
        </div>
      ))}
    </div>
  );
}

function DiffSection({ detail: { diff } }: { detail: RsiCandidateDetail }) {
  const { t } = useRsiFormat();
  return (
    <Section title={t("detail.diff")} aside={<span className="text-xs font-normal text-muted">{t(diff.mode === "replace" ? "detail.diffReplace" : "detail.diffAdd")}</span>}>
      <div className="overflow-hidden rounded-md border border-border py-1 font-mono text-xs leading-relaxed">
        {diff.removed && <DiffLines sign="-" text={diff.removed} />}
        <DiffLines sign="+" text={diff.added} />
      </div>
      {diff.prompt_block && (
        <>
          <h4 className="mt-4 text-xs font-medium text-muted">{t("detail.promptBlock")}</h4>
          <pre data-testid="rsi-prompt-block" className="mt-1 whitespace-pre-wrap break-words rounded-md bg-surface-2 px-3 py-2 font-mono text-xs leading-relaxed text-fg"><UntrustedText text={diff.prompt_block} /></pre>
        </>
      )}
    </Section>
  );
}

function GateSection({ gate }: { gate: RsiGate | null }) {
  const { t, label, int, dec, points, change, date } = useRsiFormat();
  const byId = new Map(gate?.conditions.map((c) => [c.id, c]));
  const n = gate?.numbers;
  return (
    <Section title={t("detail.gate")} aside={gate && <VerdictBadge value={gate.verdict} group="verdicts" />}>
      <p className="text-xs text-muted">{gate ? t("detail.judgedAt", { time: date(gate.judged_at) }) : t("detail.notJudged")}</p>
      <ol className="mt-2">
        {RSI_GATE_CONDITIONS.map((id) => {
          const condition = byId.get(id);
          return (
            <li key={id} data-condition={id} data-result={condition?.result ?? "none"} className="border-b border-border py-2 last:border-b-0">
              <div className="flex items-center justify-between gap-2 text-sm text-fg">
                <span>{label("conditions", id)}</span>
                {condition ? <VerdictBadge value={condition.result} group="results" /> : <span className="text-xs text-muted">{t("detail.notMeasured")}</span>}
              </div>
              {condition && <ReasonList codes={condition.reasons} />}
            </li>
          );
        })}
      </ol>
      {n && (
        <dl className="mt-3 border-t border-border pt-1">
          <RsiFact name={t("evaluation.meanDiff")}>{points(n.mean_diff)}</RsiFact>
          <RsiFact name={t("evaluation.interval")}>{t("range", { low: points(n.ci_low), high: points(n.ci_high) })}</RsiFact>
          <RsiFact name={t("evaluation.fixBreak")}>{int(n.fixes)} / {int(n.breaks)} ({t("evaluation.cases", { count: int(n.sealed_cases) })})</RsiFact>
          <RsiFact name={t("evaluation.tokens")}>{change(n.tokens_delta)}</RsiFact>
          <RsiFact name={t("evaluation.latency")}>{change(n.latency_delta)}</RsiFact>
        </dl>
      )}
      {gate?.exchange && (
        <p className="mt-3 rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
          {[
            t("detail.exchange", { gain: dec(gate.exchange.success_gain_pp) }),
            // 늘지 않은 쪽은 교환비가 없다
            gate.exchange.pp_per_token_percent !== null && t("detail.exchangeToken", { value: dec(gate.exchange.pp_per_token_percent) }),
            gate.exchange.pp_per_latency_percent !== null && t("detail.exchangeLatency", { value: dec(gate.exchange.pp_per_latency_percent) }),
          ].filter(Boolean).join(" · ")}
        </p>
      )}
      {gate && gate.history.length > 1 && (
        <details className="mt-3 text-xs text-muted">
          <summary className="cursor-pointer">{t("detail.gateHistory", { count: gate.history.length })}</summary>
          <ul className="mt-1 space-y-0.5">{gate.history.map((h, i) => <li key={i}>{date(h.judged_at)} · {label("verdicts", h.verdict)}</li>)}</ul>
        </details>
      )}
    </Section>
  );
}

/** 어디서 나온 후보인가 — 버전 사이의 간선(그래프)은 서버가 아직 채우지 않는다 */
function LineageFacts({ detail: { candidate, lineage } }: { detail: RsiCandidateDetail }) {
  const { t, int } = useRsiFormat();
  if (!lineage) return null;
  return (
    <Section title={t("views.lineage")}>
      <dl>
        <RsiFact name={t("detail.evidence")}>{int(lineage.evidence)}</RsiFact>
        <RsiFact name={t("detail.rubric")}>#{lineage.rubric_id}</RsiFact>
        <RsiFact name={t("detail.cycle")}>{lineage.cycle_id ? `#${lineage.cycle_id}` : "—"}</RsiFact>
        {lineage.parent_version && <RsiFact name={t("detail.parentVersion")}><UntrustedText text={lineage.parent_version} className="font-mono text-xs" /></RsiFact>}
        {candidate.generator_model && <RsiFact name={t("detail.generator")}><UntrustedText text={candidate.generator_model} className="font-mono text-xs" /></RsiFact>}
        <RsiFact name={t("detail.budgetUsed")}>{int(candidate.budget_used)}</RsiFact>
      </dl>
    </Section>
  );
}
