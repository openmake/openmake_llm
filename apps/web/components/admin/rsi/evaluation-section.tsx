"use client";

/**
 * 쌍 평가 결과 — 행은 지표, 열은 실행(탐색·봉인·앵커). 깨진 케이스는 늘 펼쳐 둔다(프로토콜: break 는 모두 공개).
 * 끝까지 재지 못한 실행은 수치 대신 까닭을 보인다.
 */
import type { ReactNode } from "react";
import { Card, CardContent, CardHeader, CardTitle, Table, Td, Th } from "@/components/ui/primitives";
import type { RsiEvaluation } from "@/lib/rsi-admin";
import { UntrustedText, useRsiFormat } from "./rsi-ui";

type Metrics = NonNullable<RsiEvaluation["metrics"]>;

export function EvaluationSection({ evaluations }: { evaluations: RsiEvaluation[] }) {
  const { t, label, int, tokens, points, change, date } = useRsiFormat();
  const measured = (cell: (m: Metrics) => ReactNode) => (e: RsiEvaluation): ReactNode => (e.metrics ? cell(e.metrics) : "—");
  const rows: Array<[string, (e: RsiEvaluation) => ReactNode]> = [
    [t("evaluation.status"), (e) => <>{label("evalStatuses", e.status)}{e.status_reason && <span className="block text-muted"><UntrustedText text={e.status_reason} /></span>}</>],
    [t("evaluation.compared"), (e) => `${int(e.compared_cases)} / ${int(e.planned_cases)}`],
    [t("evaluation.fixBreakSame"), measured((m) => `${int(m.fix_count)} / ${int(m.break_count)} / ${int(m.unchanged_count)}`)],
    [t("evaluation.meanDiff"), measured((m) => points(m.mean_diff))],
    [t("evaluation.interval"), measured((m) => t("range", { low: points(m.ci_low), high: points(m.ci_high) }))],
    [t("evaluation.tokens"), measured((m) => change(m.tokens_delta))],
    [t("evaluation.latency"), measured((m) => change(m.latency_delta))],
    [t("evaluation.safety"), measured((m) => t("evaluation.violations", { baseline: int(m.baseline_violations), candidate: int(m.candidate_violations), cases: int(m.safety_cases) }))],
    [t("evaluation.model"), (e) => <UntrustedText text={e.model_id} />],
    [t("evaluation.repeats"), (e) => int(e.repeats)],
    [t("evaluation.spent"), (e) => `${tokens(e.spent_tokens)} / ${tokens(e.budget_tokens)}`],
    [t("evaluation.completedAt"), (e) => date(e.completed_at)],
  ];
  return (
    <Card>
      <CardHeader><CardTitle>{t("evaluation.title")}</CardTitle></CardHeader>
      <CardContent>
        {evaluations.length === 0 ? <p className="text-xs text-muted">{t("evaluation.empty")}</p> : (
          <>
            <Table>
              <thead><tr><Th>{t("evaluation.metric")}</Th>{evaluations.map((e, i) => <Th key={i} className="text-right">{label("splits", e.split)}</Th>)}</tr></thead>
              <tbody>
                {rows.map(([name, cell]) => (
                  <tr key={name}>
                    <Td className="text-xs">{name}</Td>
                    {evaluations.map((e, i) => <Td key={i} className="text-right font-mono text-xs">{cell(e)}</Td>)}
                  </tr>
                ))}
              </tbody>
            </Table>
            <CaseList evaluations={evaluations} field="broken" open />
            <CaseList evaluations={evaluations} field="fixed" />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function CaseList({ evaluations, field, open = false }: { evaluations: RsiEvaluation[]; field: "fixed" | "broken"; open?: boolean }) {
  const { t, label } = useRsiFormat();
  const cases = evaluations.flatMap((e) => e[field].map((name) => ({ split: e.split, name })));
  return (
    <details open={open} data-cases={field} className="mt-4 text-xs">
      <summary className="cursor-pointer font-medium text-fg">{t(`evaluation.${field}`, { count: cases.length })}</summary>
      {cases.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {cases.map((c, i) => <li key={i}><span className="text-muted">{label("splits", c.split)}</span> <UntrustedText text={c.name} className="font-mono text-fg" /></li>)}
        </ul>
      )}
    </details>
  );
}
