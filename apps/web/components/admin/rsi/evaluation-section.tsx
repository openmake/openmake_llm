"use client";

/**
 * 쌍 평가 결과 — 행은 지표, 열은 실행(탐색·봉인·앵커). 깨진 케이스는 늘 펼쳐 둔다(프로토콜: break 는 모두 공개).
 * 끝까지 재지 못한 실행은 수치 대신 까닭을 보인다.
 */
import type { ReactNode } from "react";
import { Copy } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle, Table, Td, Th } from "@/components/ui/primitives";
import type { RsiEvaluation } from "@/lib/rsi-admin";
import { notify } from "@/lib/toast";
import { PilotFindings } from "./pilot-findings";
import { UntrustedText, useRsiFormat } from "./rsi-ui";

type Metrics = NonNullable<RsiEvaluation["metrics"]>;

/** 평가 명령에 넘길 후보 파일을 그대로 복사한다 — 평가는 서버에서 명령으로 돌린다 */
function CopyInput({ input }: { input: Record<string, unknown> }) {
  const { t } = useRsiFormat();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(input, null, 2));
      notify({ tone: "success", message: t("evaluation.inputCopied") });
    } catch {
      notify({ tone: "error", message: t("evaluation.inputCopyFailed") });
    }
  };
  return <Button size="sm" variant="outline" onClick={() => void copy()}><Copy className="h-3.5 w-3.5" aria-hidden /> {t("evaluation.copyInput")}</Button>;
}

export function EvaluationSection({ evaluations, input }: { evaluations: RsiEvaluation[]; input: Record<string, unknown> | null }) {
  const { t, label, int, tokens, points, pct, change, date } = useRsiFormat();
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
    // 고칠 여지 — 끝낸 탐색에만 있다. 까닭은 표 아래(PilotFindings)에 적는다
    ...(evaluations.some((e) => e.headroom) ? [
      [t("evaluation.baselineAccuracy"), (e) => pct(e.headroom?.baseline_accuracy)],
      [t("evaluation.baselineMissed"), (e) => (e.headroom ? `${int(e.headroom.fixable_cases)} / ${int(e.headroom.cases)}` : "—")],
      [t("evaluation.neededNetFixes"), (e) => int(e.headroom?.needed_net_fixes)],
    ] satisfies typeof rows : []),
    [t("evaluation.model"), (e) => <UntrustedText text={e.model_id} />],
    [t("evaluation.repeats"), (e) => int(e.repeats)],
    [t("evaluation.spent"), (e) => `${tokens(e.spent_tokens)} / ${tokens(e.budget_tokens)}`],
    [t("evaluation.completedAt"), (e) => date(e.completed_at)],
  ];
  return (
    <Card>
      <CardHeader><CardTitle className="flex flex-wrap items-center justify-between gap-2"><span>{t("evaluation.title")}</span>{input && <CopyInput input={input} />}</CardTitle></CardHeader>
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
            <PilotFindings evaluations={evaluations} />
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
