"use client";

/**
 * 결정하기 전에 사람이 보는 것 — 근거 요약, 루브릭 네 항목, 누출 확인, 멈춘 까닭. 후보 상세와 루브릭 검토가 함께 쓴다.
 * 지침은 다른 사용자에게도 실린다. 한 사용자나 조직의 말이 섞였는지는 자동 검사가 놓칠 수 있어, 사람이 견주도록 근거와 글을 나란히 둔다.
 */
import type { RsiCandidateDetail, RsiEvidence, RsiRubric } from "@/lib/rsi-admin";
import { RsiFact, StageCause, UntrustedText, useRsiFormat } from "./rsi-ui";

/** 서버가 건수와 사용자 수만 주는 목록(루브릭)에서도 쓴다 */
type Evidence = Pick<RsiEvidence, "total" | "users"> & Partial<RsiEvidence>;

/** 한 사람·한 조직에서만 나온 근거 — 그쪽의 말이 모두에게 새어 나갈 수 있어 눈에 띄게 알린다 */
function NarrowEvidence({ evidence }: { evidence: Evidence }) {
  const { t } = useRsiFormat();
  const key = evidence.one_organization ? "detail.oneOrganization" : evidence.users === 1 ? "detail.oneUser" : null;
  return key && <p data-testid="rsi-narrow-evidence" className="mt-2 rounded-md bg-warn-soft px-3 py-2 text-xs font-medium text-warn">{t(key)}</p>;
}

/** `kinds` 가 없으면 신호 종류를 알려 주지 않는 서버다 — 그렇다고 적는다 */
export function EvidenceSummary({ evidence }: { evidence: Evidence }) {
  const { t, label, int, date } = useRsiFormat();
  if (evidence.total === 0) return <p className="text-xs text-muted">{t("detail.noEvidence")}</p>;
  return (
    <div data-testid="rsi-evidence">
      <p className="text-sm text-fg">{t("detail.evidenceSummary", { total: int(evidence.total), users: int(evidence.users) })}</p>
      <p className="text-xs text-muted">
        {evidence.first_at && <>{date(evidence.first_at)} – {date(evidence.last_at)} · </>}{t("detail.evidenceMasked")}
      </p>
      <NarrowEvidence evidence={evidence} />
      {evidence.kinds ? (
        <ul className="mt-2 divide-y divide-border border-t border-border">
          {evidence.kinds.map((k, i) => (
            <li key={i} className="py-2">
              <div className="flex items-baseline justify-between gap-3 text-xs text-fg">
                <span>{label("signals", k.signal_type)} <span className="text-muted">· {label("outcomes", k.outcome)}</span></span>
                <span className="shrink-0 font-mono">{t("detail.times", { count: int(k.count) })}</span>
              </div>
              <UntrustedText className="font-mono text-xs text-fg-2" text={Object.entries(k.detail ?? {}).map(([name, v]) => `${name}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(" ")} />
            </li>
          ))}
        </ul>
      ) : <p className="mt-2 text-xs text-muted">{t("detail.noKinds")}</p>}
    </div>
  );
}

export function RubricFields({ rubric }: { rubric: Pick<RsiRubric, "behavior" | "context" | "boundary" | "counterexamples"> }) {
  const { t } = useRsiFormat();
  return (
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
  );
}

/** 왜 멈췄는가 — 멈춘 때와 까닭, 안전 규칙에 막힌 호출의 수. 재개하면 이것을 확인한 것으로 본다 */
export function PauseFacts({ promotion: { paused_at, history, observed } }: { promotion: NonNullable<RsiCandidateDetail["promotion"]> }) {
  const { t, int, date } = useRsiFormat();
  const pause = history.findLast((h) => h.event === "paused");
  return (
    <dl data-testid="rsi-pause-facts">
      <RsiFact name={t("paused.at")}>{date(paused_at)}</RsiFact>
      <RsiFact name={t("canary.safetyEvents")}>
        <span className="block text-right">{observed ? t("paused.eventsValue", { events: int(observed.safety_events), users: int(observed.safety_users) }) : t("canary.notObserved")}</span>
        {observed?.observed_at && <span className="block text-right text-xs text-muted">{t("canary.observedAt", { time: date(observed.observed_at) })}</span>}
      </RsiFact>
      {pause?.reason && <RsiFact name={t("paused.reason")}><span className="block text-right"><StageCause {...pause}><UntrustedText text={pause.reason} /></StageCause></span></RsiFact>}
    </dl>
  );
}

/** 승인 확인 창에 넣는 물음 — 확인할 글을 창 안에 다시 보인다 */
export function LeakCheck({ text, evidence }: { text: string; evidence: Evidence | null }) {
  const { t } = useRsiFormat();
  return (
    <div data-testid="rsi-leak-check">
      <p className="text-fg">{t("leak.check")}</p>
      {evidence && <NarrowEvidence evidence={evidence} />}
      <div role="region" aria-label={t("leak.text")} tabIndex={0} className="mt-2 max-h-40 overflow-y-auto rounded-md bg-surface-2 px-3 py-2 text-xs text-fg">
        <UntrustedText text={text} />
      </div>
    </div>
  );
}
