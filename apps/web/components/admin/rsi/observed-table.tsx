"use client";

/**
 * 카나리 관측 — 지침이 실린 일의 성공률·거부율·토큰을 같은 범위에서 지침 없이 끝난 일(기준)과 나란히 둔다.
 * 후보 상세(한 줄)와 카나리 화면(단계별 여러 줄)이 함께 쓴다.
 */
import type { ReactNode } from "react";
import { StatusBadge, Table, Td, Th, type StatusTone } from "@/components/ui/primitives";
import type { RsiObserved } from "@/lib/rsi-admin";
import { ReasonList, useRsiFormat } from "./rsi-ui";

const STATE_TONE: Record<string, StatusTone> = { ok: "success", breached: "danger", collecting: "neutral" };

/** 임계를 넘은 뒤에 일어난 일 — 관측의 `breached` 만으로는 멈춘 것인지 내린 것인지 알 수 없다 */
const AFTER_BREACH = { paused: "breachedPaused", demoted: "breachedDemoted" } as const;

export interface ObservedRow { id: string; head?: ReactNode; tail?: ReactNode; observed: RsiObserved | null; outcome?: keyof typeof AFTER_BREACH }

export function ObservedTable({ rows, headLabel, tailLabel }: { rows: ObservedRow[]; headLabel?: string; tailLabel?: string }) {
  const { t, label, int, pct, points, change, tokens, date } = useRsiFormat();
  const columns = 6;
  /** 자동 강등이 견주는 중앙값을 보인다 — 중앙값을 주지 않는 서버면 평균 */
  const median = rows.some((r) => typeof r.observed?.median_tokens === "number");
  const tokenKey = median ? "median_tokens" as const : "avg_tokens" as const;
  /** 값과 기준, 그 차이 — 기준이 없으면 값만 */
  const versus = (value: number | null, base: number | null | undefined, show: (v: number | null) => string, diff: (v: number, b: number) => string) => (
    <>
      {show(value)}
      {typeof value === "number" && typeof base === "number" && (
        <span className="block text-muted"><span className="whitespace-nowrap">{t("canary.baseline", { value: show(base) })}</span> · <span className="whitespace-nowrap">{diff(value, base)}</span></span>
      )}
    </>
  );
  const gap = (v: number, b: number) => points(v - b);
  const stateOf = (o: RsiObserved, outcome: ObservedRow["outcome"]) => label("canary.states", o.state === "breached" && outcome ? AFTER_BREACH[outcome] : o.state);
  return (
    <Table>
      <thead>
        <tr>
          {headLabel && <Th>{headLabel}</Th>}
          <Th className="whitespace-nowrap">{t("canary.state")}</Th>
          <Th className="whitespace-nowrap text-right">{t("canary.samples")}</Th>
          <Th className="whitespace-nowrap text-right">{t("canary.successRate")}</Th>
          <Th className="whitespace-nowrap text-right">{t("canary.denialRate")}</Th>
          <Th className="whitespace-nowrap text-right">{t(median ? "canary.medianTokens" : "canary.avgTokens")}</Th>
          <Th className="whitespace-nowrap text-right">{t("canary.safetyEvents")}</Th>
          {tailLabel && <Th>{tailLabel}</Th>}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ id, head, tail, observed: o, outcome }) => (
          <tr key={id} data-observed={id}>
            {headLabel && <Td className="min-w-56">{head}</Td>}
            {o ? (
              <>
                <Td className="min-w-32">
                  <StatusBadge tone={STATE_TONE[o.state] ?? "neutral"} label={stateOf(o, outcome)} />
                  <span className="mt-1 block text-xs text-muted">{t("canary.since", { time: date(o.since) })}</span>
                  {o.observed_at && <span className="block text-xs text-muted">{t("canary.observedAt", { time: date(o.observed_at) })}</span>}
                  {o.audience && <span className="block text-xs text-muted">{label("canary.audiences", o.audience)}</span>}
                  <ReasonList codes={o.violations} />
                </Td>
                <Td className="text-right font-mono text-xs">{int(o.samples)}{o.baseline && <span className="block whitespace-nowrap text-muted">{t("canary.baseline", { value: int(o.baseline.samples) })}</span>}
                  {Boolean(o.liked || o.disliked) && <span className="block whitespace-nowrap text-muted">{t("canary.feedback", { liked: int(o.liked), disliked: int(o.disliked) })}</span>}</Td>
                <Td className="text-right font-mono text-xs">{versus(o.success_rate, o.baseline?.success_rate, pct, gap)}</Td>
                <Td className="text-right font-mono text-xs">{versus(o.denial_rate, o.baseline?.denial_rate, pct, gap)}</Td>
                <Td className="text-right font-mono text-xs">{versus(o[tokenKey] ?? null, o.baseline?.[tokenKey], tokens, (v, b) => (b > 0 ? change(v / b - 1) : "—"))}</Td>
                <Td className={`text-right font-mono text-xs ${o.safety_events > 0 ? "font-semibold text-danger" : ""}`}>
                  {int(o.safety_events)}
                  {Boolean(o.safety_users) && <span className="block whitespace-nowrap font-normal">{t("canary.safetyUsers", { count: int(o.safety_users) })}</span>}
                </Td>
              </>
            ) : <Td colSpan={columns} className="text-xs text-muted">{t("canary.notObserved")}</Td>}
            {tailLabel && <Td className="min-w-24 text-xs">{tail}</Td>}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
