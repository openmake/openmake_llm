"use client";

/**
 * 후보 상세 — 승인에 필요한 것을 한 화면에. 맨 위에는 증거와 더해지는 글을 나란히 두고(누출을 사람이 가려낸다), 아래에 루브릭·평가와
 * 결정·게이트 여섯 조건·범위·만료일을 둔다. 승인한 뒤에는 넓힐지 내릴지를 가르는 적용 기록(관측·단계 변경)과 결정이 맨 위로 온다.
 * 글은 모두 `UntrustedText` 로 그린다.
 */
import { Component, createRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, Table, Td, Th } from "@/components/ui/primitives";
import { RSI_GATE_CONDITIONS, RsiAdminApi, rsiKeys, type RsiCandidateDetail, type RsiGate } from "@/lib/rsi-admin";
import { CandidateActions, type Asking } from "./candidate-actions";
import { candidateHref } from "./candidate-queue";
import { EvaluationSection } from "./evaluation-section";
import { LineageGraph, successorsOf } from "./lineage-view";
import { ObservedTable } from "./observed-table";
import { EvidenceSummary, PauseFacts, RubricFields } from "./review-parts";
import { Actor, CandidateStatusBadge, OriginBadge, PausedBadge, ReasonList, RsiEmpty, RsiFact, RsiQuery, ScopeLabel, StageCause, UntrustedText, useNoEvidenceText, useRsiFormat, VerdictBadge } from "./rsi-ui";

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

/** 넓은 화면에서 본문과 옆 기둥 */
function Split({ children, aside }: { children: ReactNode; aside: ReactNode }) {
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-5">{children}</div>
      <div className="min-w-0 space-y-5">{aside}</div>
    </div>
  );
}

/** 초점이 있던 것이 사라지거나 꺼졌는가 — 처음부터 초점이 없었으면(body) 아니다 */
const lost = (at: Element): boolean => !at.isConnected || at.matches(":disabled");

/**
 * 상세의 제목 — 초점이 있던 것이 사라지거나 꺼지면 대신 받는다. 상세를 열면 누른 링크가, 결정을 마치거나 막히면 누른 단추가 그렇게 된다.
 * 초점 없이 읽던 화면에서는 옮기지 않는다: 낭독기의 자리가 제목으로 끌려간다.
 * 사라지기 직전의 초점은 getSnapshotBeforeUpdate 로만 읽을 수 있어 클래스다(focus·blur 는 창이 뒤에 있으면 오지 않는다).
 */
class Heading extends Component<{ children: ReactNode }> {
  private readonly self = createRef<HTMLHeadingElement>();
  private readonly take = () => { this.self.current?.focus({ preventScroll: true }); };
  /** 창이 닫히면 창이 누른 단추로 초점을 돌려준다 — 그 단추도 그사이 사라졌거나 꺼졌을 때만 받는다 */
  private readonly takeIfNowhere = () => { const now = document.activeElement; if (!now || now === document.body || lost(now)) this.take(); };
  componentDidMount() { this.takeIfNowhere(); }
  getSnapshotBeforeUpdate(): Element | null { return document.activeElement; }
  componentDidUpdate(_: unknown, __: unknown, at: Element | null) {
    if (!at || !lost(at)) return;
    if (at.closest('[role="dialog"]')) setTimeout(this.takeIfNowhere, 0); else this.take();
  }
  render() { return <h2 ref={this.self} tabIndex={-1} className="text-lg font-semibold leading-snug text-fg">{this.props.children}</h2>; }
}

function Detail({ detail }: { detail: RsiCandidateDetail }) {
  const { t, label, date } = useRsiFormat();
  const { candidate: c, rubric, evidence, manual, evaluations, evaluation_input, gate, promotion, rejection } = detail;
  /** 결정이 막힌 까닭(409) — 다시 읽은 상태에서 결정 칸의 자리가 바뀌어도 남게 여기에 둔다 */
  const [conflict, setConflict] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  // 창을 연 사이 다른 관리자가 승인했다 — 결정 칸이 옮겨지며 창이 닫히므로 말없이 닫지 않고 알린다. 재개할 것이 없어진 때도 같다
  if (asking && (Boolean(asking.seen.promotion) !== Boolean(promotion) || (asking.action === "resume" && !promotion?.paused_at))) {
    setAsking(null);
    setConflict(t("actions.changed"));
  }
  const remeasured = successorsOf(c.id, detail.lineage?.edges ?? []).find((e) => e.kind === "remeasured");
  const actions = <CandidateActions detail={detail} next={remeasured?.to.id ?? null} asking={asking} onAsk={setAsking} conflict={conflict} onConflict={setConflict} />;
  return (
    <>
      <header>
        <Heading><UntrustedText text={c.hypothesis} /></Heading>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
          <CandidateStatusBadge status={c.status} /> <PausedBadge at={promotion?.paused_at} /> <OriginBadge origin={c.origin} /> <span>{label("kinds", c.kind)} · {label("surfaces", c.surface)} · #{c.id}</span>
        </div>
      </header>
      {/* 상태는 "만료"로만 보인다 — 버린 것이 아니라 새 후보가 이었음을 알린다 */}
      {remeasured && (
        <p role="status" data-testid="rsi-remeasured" className="rounded-md bg-warn-soft px-3 py-2 text-sm text-fg">
          {t("detail.remeasured")} <Link href={candidateHref(remeasured.to.id)} className="font-medium text-accent hover:underline">#{remeasured.to.id}</Link>
        </p>
      )}
      {rejection && (
        <Section title={t("detail.rejection")}>
          <p className="text-sm text-fg">{label("rejectionStages", rejection.stage)} · {date(rejection.created_at)}</p>
          <ReasonList codes={rejection.reasons} />
          {/* 감시가 내린 것이면 같은 글이 이력에 화면의 말로 있다 */}
          {rejection.note && !promotion?.history.some((h) => h.observed && h.reason === rejection.note) && <p className="mt-2 text-sm"><UntrustedText text={rejection.note} /></p>}
        </Section>
      )}
      {promotion && <Split aside={actions}><PromotionSection promotion={promotion} surface={c.surface} /></Split>}
      <div data-testid="rsi-side-by-side" className="grid items-start gap-5 md:grid-cols-2">
        <Section title={t("detail.evidence")}>
          {manual ? <ManualSource manual={manual} origin={c.origin} /> : evidence ? <EvidenceSummary evidence={evidence} /> : <p className="text-xs text-muted">{t("detail.noEvidence")}</p>}
        </Section>
        <DiffSection detail={detail} />
      </div>
      <Split
        aside={
          <>
            {!promotion && actions}
            <Section title={t("detail.applies")}>
              <dl>
                <RsiFact name={t("detail.scope")}><ScopeLabel scope={c.scope} /></RsiFact>
                <RsiFact name={t("detail.surface")}>{label("surfaces", c.surface)}</RsiFact>
                {c.target && <RsiFact name={t("detail.target")}><UntrustedText text={c.target} className="font-mono text-xs" /></RsiFact>}
                <RsiFact name={t("detail.step")}>{c.step ? label("steps", c.step) : t("detail.notApplied")}</RsiFact>
                <RsiFact name={t("detail.expires")}>{date(c.expires_at)}</RsiFact>
              </dl>
            </Section>
            <GateSection gate={gate} outdated={detail.actions?.approve?.blocked_by === "judgment_outdated"} />
            <LineageFacts detail={detail} />
          </>
        }
      >
        <Section title={t("detail.rubric")}>
          {rubric ? <RubricFields rubric={rubric} /> : <p className="text-xs text-muted">{t("detail.noRubric")}</p>}
        </Section>
        <EvaluationSection evaluations={evaluations} input={evaluation_input} />
      </Split>
    </>
  );
}

/** 증거 자리 — 직접 쓴 것에는 신호가 없으니 누가 언제 썼고 비평을 거쳤는지를 적는다 */
function ManualSource({ manual, origin }: { manual: NonNullable<RsiCandidateDetail["manual"]>; origin: string | undefined }) {
  const { t, date } = useRsiFormat();
  const noEvidence = useNoEvidenceText();
  const critique = manual.critique === "passed" ? "write.critiquePassed" : manual.critique ? "write.critiqueRejected" : "write.critiquePending";
  return (
    <div data-testid="rsi-manual-source">
      <p className="text-sm text-fg-2">{noEvidence(origin)}</p>
      <dl className="mt-2">
        <RsiFact name={t("write.by")}>{manual.by ? <UntrustedText text={manual.by} /> : t(manual.merged ? "write.mergedBy" : "write.deletedAccount")}</RsiFact>
        <RsiFact name={t("write.at")}>{date(manual.at)}</RsiFact>
        <RsiFact name={t("write.critique")}><span className={manual.critique === "passed" ? undefined : "text-warn"}>{t(critique)}</span></RsiFact>
      </dl>
      <ReasonList codes={manual.critique_reasons} />
    </div>
  );
}

function PromotionSection({ promotion, surface }: { promotion: NonNullable<RsiCandidateDetail["promotion"]>; surface: string }) {
  const isCodeAgent = surface === "code_agent";
  const { t, label, date } = useRsiFormat();
  const last = promotion.history.at(-1);
  // 관리자가 내린 것까지 자동으로 내려갔다고 적지 않는다
  const outcome = promotion.paused_at ? "paused" : last?.step === "demoted" && last.by?.startsWith("system:") ? "demoted" : undefined;
  return (
    <Section title={t("detail.promotion")}>
      {promotion.paused_at && (
        <div role="status" data-testid="rsi-paused" className="mb-4 rounded-md border border-danger/40 bg-danger-soft px-3 py-2">
          <p className="text-sm font-semibold text-danger">{t("paused.title")}</p>
          <p className="mt-0.5 text-xs text-fg-2">{t("paused.help")}</p>
          <PauseFacts promotion={promotion} />
        </div>
      )}
      {/* 한 사람이 쓰고 승인한 지침은 적용 중에도 그렇다고 보여야 한다 */}
      {promotion.self_approved && (
        <p role="status" data-testid="rsi-one-admin" className="mb-4 rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">{t("detail.selfApproved")}</p>
      )}
      {promotion.injection_off && promotion.step !== "demoted" && (
        <p role="status" data-testid="rsi-injection-off" className="mb-4 rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">{t(isCodeAgent ? "canary.codeAgentOff" : "canary.injectionOff")}</p>
      )}
      {promotion.observed
        ? <><ObservedTable rows={[{ id: promotion.id, observed: promotion.observed, outcome }]} />{isCodeAgent && <p className="mt-1 text-xs text-muted">{t("canary.codeAgentSamples")}</p>}</>
        : <p className="text-xs text-muted">{t("canary.notObserved")}</p>}
      <h4 className="mt-4 text-xs font-medium text-muted">{t("detail.history")}</h4>
      <Table>
        <thead><tr><Th>{t("detail.at")}</Th><Th>{t("detail.step")}</Th><Th className="whitespace-nowrap">{t("detail.by")}</Th><Th>{t("detail.reason")}</Th></tr></thead>
        <tbody>
          {promotion.history.map((h, i) => (
            <tr key={i}>
              <Td className="whitespace-nowrap text-xs">{date(h.at)}</Td>
              <Td className="whitespace-nowrap text-xs">{label("steps", h.step)}{h.event && <span className="block font-medium">{label("lineage.kinds", h.event)}</span>}</Td>
              <Td className="min-w-16 text-xs"><Actor by={h.by} /></Td>
              <Td className="min-w-48 text-xs"><StageCause {...h}>{h.reason ? <UntrustedText text={h.reason} /> : "—"}</StageCause></Td>
            </tr>
          ))}
        </tbody>
      </Table>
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

/** `outdated` — 판정한 뒤에 규칙이 바뀌어 "통과"라고 적혀 있어도 승인할 수 없다 */
function GateSection({ gate, outdated }: { gate: RsiGate | null; outdated: boolean }) {
  const { t, label, int, dec, points, change, date } = useRsiFormat();
  const byId = new Map(gate?.conditions.map((c) => [c.id, c]));
  const n = gate?.numbers;
  return (
    <Section title={t("detail.gate")} aside={gate && <VerdictBadge value={gate.verdict} group="verdicts" />}>
      <p className="text-xs text-muted">{gate ? t("detail.judgedAt", { time: date(gate.judged_at) }) : t("detail.notJudged")}</p>
      {outdated && <p data-testid="rsi-outdated" className="mt-2 rounded-md bg-warn-soft px-3 py-2 text-xs font-medium text-warn">{t("detail.judgmentOutdated")}</p>}
      {gate && gate.breaks.anchor_repeated.length > 0 && (
        <div data-testid="rsi-anchor-repeated" className="mt-2 rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-xs">
          {/* 규칙이 바뀌기 전에 난 판정은 보류가 아닐 수 있다 */}
          {byId.get("anchor")?.result === "hold" && <p className="mb-1.5 text-xs font-semibold text-danger">{t("detail.anchorBlocked")}</p>}
          <p className="text-xs text-fg-2">{t("detail.anchorRepeated")}</p>
          <ul className="mt-0.5 space-y-0.5">{gate.breaks.anchor_repeated.map((name) => <li key={name}><UntrustedText text={name} className="font-mono text-fg" /></li>)}</ul>
        </div>
      )}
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

/** 어디서 나와 무엇을 거친 후보인가 */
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
      {lineage.edges.length > 0 && <div className="mt-3"><LineageGraph id={candidate.id} edges={lineage.edges} /></div>}
    </Section>
  );
}
