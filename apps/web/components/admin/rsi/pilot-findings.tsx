"use client";

/**
 * 탐색이 알려 준 것 — 어떤 글로도 통과할 수 없었던 까닭과, 그 탐색으로 봉인을 열 조건.
 * 서버의 글(reason·detail)은 한국어뿐이라 조건의 이름(id)과 코드, 수로 화면의 말을 만든다. 모르는 조건이나 코드일 때만 서버의 글을 그대로 보인다.
 * 조건이 다 맞아도 열어도 된다고 적지 않는다 — 횟수·예산·작업 트리는 점검 명령(PREFLIGHT)이 본다.
 */
import { Fragment } from "react";
import { StatusBadge } from "@/components/ui/primitives";
import type { RsiEvaluation } from "@/lib/rsi-admin";
import { UntrustedText, useRsiFormat } from "./rsi-ui";

const FINAL_CHECK = "npm run eval:rsi -- … --stage check-open-conditions";
const PREFLIGHT = "npm run eval:rsi -- … --stage preflight";

export function PilotFindings({ evaluations }: { evaluations: RsiEvaluation[] }) {
  return evaluations.map((e, i) => (
    <Fragment key={i}>
      {e.headroom?.reason && <NoHeadroom evaluation={e} headroom={e.headroom} />}
      {e.opening?.conditions?.length ? <OpeningConditions evaluation={e} opening={e.opening} /> : null}
    </Fragment>
  ));
}

/** 오류가 아니라 알림이다 — 글을 고쳐 다시 재도 소용없다는 것을 알린다 */
function NoHeadroom({ evaluation, headroom }: { evaluation: RsiEvaluation; headroom: NonNullable<RsiEvaluation["headroom"]> }) {
  const { t, int, date } = useRsiFormat();
  return (
    <div role="note" data-testid="rsi-no-headroom" className="mt-4 rounded-md border border-border bg-surface-2 px-3 py-2 text-xs">
      <p className="font-medium text-fg">{t("evaluation.noHeadroom.title", { time: date(evaluation.completed_at) })}</p>
      <p className="mt-0.5 text-fg-2">{t("evaluation.noHeadroom.body", { fixable: int(headroom.fixable_cases), needed: int(headroom.needed_net_fixes) })}</p>
    </div>
  );
}

function OpeningConditions({ evaluation, opening }: { evaluation: RsiEvaluation; opening: NonNullable<RsiEvaluation["opening"]> }) {
  const { t, label, int, dec, pct, change, date } = useRsiFormat();
  const { limits, conditions, plan } = opening;
  const unknown = opening.not_checked ?? [];
  const { metrics, headroom } = evaluation;
  const stop = opening.pilot_stop;
  const stopKey = stop && `evaluation.opening.stop.${stop.code}`;
  const stopText = stopKey && t.has(stopKey) ? t(stopKey, { measured: dec(stop.measured), needed: dec(stop.needed) }) : null;
  const pilots = opening.same_plan_pilots;
  const growth = (kind: "tokens" | "latency"): string => {
    const value = metrics?.[`${kind}_delta`];
    // 재지 못한 증가는 null 이다 — 0% 로 적지 않는다
    return typeof value === "number" ? t(`evaluation.opening.detail.${kind}`, { value: change(value), limit: change(limits?.[`${kind}_delta`]) }) : t(`evaluation.opening.detail.${kind}Unknown`);
  };
  const details: Record<string, (met: boolean) => string> = {
    pilot_passed: (met) => [
      met ? t("evaluation.opening.detail.passed") : stopText ?? t("evaluation.opening.detail.notPassed"),
      ...(pilots && pilots > 1 ? [t("evaluation.opening.detail.repeated", { count: int(pilots) })] : []),
    ].join(" "),
    baseline_accuracy: () => t("evaluation.opening.detail.below", { value: pct(headroom?.baseline_accuracy), limit: pct(limits?.baseline_accuracy) }),
    cost_growth: () => `${growth("tokens")} · ${growth("latency")}`,
    ring0: (met) => t(`evaluation.opening.detail.${met ? "ring0Same" : "ring0Changed"}`),
  };
  /** 화면의 말로 다 옮겼는가 — 까닭의 코드나 잰 횟수가 없는 서버도 있다 */
  const explained = (id: string, met: boolean) => Object.hasOwn(details, id) && (id !== "pilot_passed" || (met ? pilots !== undefined : stopText !== null));
  const name = (id: string) => (id ? label("evaluation.opening.conditions", id) : t("evaluation.opening.unnamed"));
  const unmet = conditions.filter((c) => c.met !== true).length;
  // 판정하지 못한 조건이 있으면 나머지가 모두 맞아도 맞는다고 적지 않는다
  const summary = unmet > 0 ? t("evaluation.opening.someUnmet", { count: int(unmet) })
    : unknown.length > 0 ? t("evaluation.opening.someUnknown", { count: int(unknown.length) }) : t("evaluation.opening.allMet");
  return (
    <section data-testid="rsi-opening" className="mt-4 rounded-md border border-border px-3 py-2 text-xs">
      <h3 className="text-sm font-medium text-fg">{t("evaluation.opening.title")}</h3>
      <p className="mt-0.5 text-muted">{t("evaluation.opening.asOf", { time: date(evaluation.completed_at) })}</p>
      {plan && (
        <p className="mt-0.5 break-words text-muted" data-testid="rsi-opening-plan">
          {t("evaluation.opening.plan")} <span className="font-mono"><UntrustedText text={plan.protocol_hash} /></span>
          {plan.sealed_model && (
            <> · {t("evaluation.opening.sealedModel")} <span className="font-mono"><UntrustedText text={[plan.sealed_model.id, plan.sealed_model.version].filter(Boolean).join(" · ")} /></span></>
          )}
        </p>
      )}
      <ul className="mt-1">
        {conditions.map((c, i) => (
          <li key={i} data-opening={c.id} data-met={c.met === true} className="border-b border-border py-2">
            <div className="flex items-center justify-between gap-2 text-sm text-fg">
              <UntrustedText text={name(c.id)} />
              <StatusBadge tone={c.met === true ? "success" : "warning"} label={t(c.met === true ? "evaluation.opening.met" : "evaluation.opening.unmet")} />
            </div>
            {Object.hasOwn(details, c.id) && <p className="mt-0.5 text-fg-2">{details[c.id](c.met === true)}</p>}
            {!explained(c.id, c.met === true) && c.detail && (
              <p className="mt-0.5 text-muted">{t("evaluation.opening.serverNote")} <UntrustedText text={c.detail} /></p>
            )}
          </li>
        ))}
        {unknown.map((id) => (
          <li key={id} data-opening={id} data-met="unknown" className="border-b border-border py-2">
            <div className="flex items-center justify-between gap-2 text-sm text-fg">
              <UntrustedText text={name(id)} />
              <StatusBadge tone="neutral" label={t("evaluation.opening.unknown")} />
            </div>
            <p className="mt-0.5 text-fg-2">{t("evaluation.opening.detail.notChecked")}</p>
          </li>
        ))}
      </ul>
      <p className="mt-2 font-medium text-fg">{summary}</p>
      <p className="mt-1 text-fg-2">{t("evaluation.opening.samePlan")}</p>
      <p className="mt-1 text-fg-2">{t("evaluation.opening.finalCheck")}</p>
      <code className="mt-1 block break-words rounded bg-surface-2 px-2 py-1 font-mono text-fg">{FINAL_CHECK}</code>
      <p className="mt-1 text-fg-2">{t("evaluation.opening.preflight")}</p>
      <code className="mt-1 block break-words rounded bg-surface-2 px-2 py-1 font-mono text-fg">{PREFLIGHT}</code>
    </section>
  );
}
