"use client";

/**
 * 루브릭 검토 — 되풀이된 실패에서 나온 초안을 받아들이거나 물린다. 루브릭과 근거를 나란히 보인다.
 * 받아들인 루브릭은 서버가 사용자 수와 조직을 따지지 않고 후보로 만들 수 있다 — 확인 창에서 그렇게 알리고 누출을 확인하게 한다.
 */
import { useState } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, NativeSelect, StatusBadge, type StatusTone } from "@/components/ui/primitives";
import { isRsiConflict, RSI_RUBRIC_STATUSES, RsiAdminApi, rsiKeys, rsiRefusalCode, type RsiRubric, type RsiRubricStatus } from "@/lib/rsi-admin";
import { notify } from "@/lib/toast";
import { DecideButton, DecidingNote, useRereadWhileDeciding } from "./deciding";
import { EvidenceSummary, LeakCheck, RubricFields } from "./review-parts";
import { FilteredCount, FocusKeeper } from "./focus-keeper";
import { OriginBadge, ReasonDialog, RsiEmpty, RsiQuery, ScopeLabel, useNoEvidenceText, useRefusalText, useRsiFormat } from "./rsi-ui";

type Decision = "accept" | "reject";
const TONE: Record<RsiRubricStatus, StatusTone> = { draft: "accent", accepted: "success", rejected: "danger", retired: "neutral" };

/** 후보가 되기 전에는 몇 번이든 바꿀 수 있다 — 이미 그 상태인 쪽만 뺀다 */
const decisionsFor = ({ status, has_candidate }: RsiRubric): Decision[] => {
  if (has_candidate || status === "retired") return [];
  return (["accept", "reject"] as const).filter((d) => status !== (d === "accept" ? "accepted" : "rejected"));
};
const evidenceOf = (r: RsiRubric) => r.evidence_summary ?? { total: r.evidence, users: r.users };
const textOf = (r: RsiRubric): string => [r.behavior, r.context, r.boundary, ...r.counterexamples].join("\n");

export function RubricReview() {
  const { t, label } = useRsiFormat();
  const refusal = useRefusalText();
  const client = useQueryClient();
  const [status, setStatus] = useState<string>("draft");
  const [asking, setAsking] = useState<{ rubric: RsiRubric; decision: Decision } | null>(null);
  useRereadWhileDeciding(asking !== null);
  const query = useQuery({ queryKey: rsiKeys.rubrics(status), queryFn: () => RsiAdminApi.rubrics(status), staleTime: 0, placeholderData: keepPreviousData });

  const review = async (reason: string) => {
    if (!asking) return;
    try {
      await RsiAdminApi.reviewRubric(asking.rubric, asking.decision, reason);
      notify({ tone: "success", message: t(`rubrics.${asking.decision}Done`) });
    } catch (e) {
      // 그사이 후보가 되었거나 다른 결정이 먼저 닿았다 — 닫고 새 상태를 보인다. 목록이 길 수 있어 까닭은 화면 어디서나 보이는 알림으로 준다
      if (!isRsiConflict(e)) throw e;
      notify({ tone: "error", message: rsiRefusalCode(e) === "already_decided" ? t("rubrics.changed") : refusal(e) });
    }
    setAsking((now) => (now === asking ? null : now));
    await client.invalidateQueries({ queryKey: rsiKeys.all });
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-fg-2">{t("rubrics.help")}</p>
      <NativeSelect className="w-auto" aria-label={t("queue.status")} value={status} onChange={(e) => setStatus(e.target.value)}>
        {RSI_RUBRIC_STATUSES.map((s) => <option key={s} value={s}>{label("rubricStatuses", s)}</option>)}
        <option value="">{t("queue.allStatuses")}</option>
      </NativeSelect>
      <FilteredCount filter={status} query={query} count={({ rubrics }) => rubrics.length} />
      <FocusKeeper as="section" label={t("views.rubrics")} className="space-y-4">
        <RsiQuery query={query}>
          {({ rubrics }) => rubrics.length === 0
            ? <RsiEmpty title={t(status === "draft" ? "rubrics.empty" : "rubrics.emptyFiltered")} hint={status === "draft" ? t("queue.emptyHint") : undefined} />
            : <>{rubrics.map((r) => <RubricCard key={r.id} rubric={r} asking={asking !== null} onAsk={(decision) => setAsking({ rubric: r, decision })} />)}</>}
        </RsiQuery>
      </FocusKeeper>
      {asking && (
        <ReasonDialog
          target={`rubric:${asking.rubric.id}`}
          title={t(`rubrics.${asking.decision}`)}
          description={
            <>
              <p>{t(`rubrics.${asking.decision}Confirm`)}</p>
              {asking.decision === "accept" && <LeakCheck text={textOf(asking.rubric)} evidence={evidenceOf(asking.rubric)} />}
            </>
          }
          confirmLabel={t(`rubrics.${asking.decision}`)}
          danger={asking.decision === "reject"}
          onClose={() => setAsking(null)}
          onConfirm={review}
        />
      )}
    </div>
  );
}

function RubricCard({ rubric: r, asking, onAsk }: { rubric: RsiRubric; asking: boolean; onAsk: (decision: Decision) => void }) {
  const { t, label, date } = useRsiFormat();
  const noEvidence = useNoEvidenceText();
  const decisions = decisionsFor(r);
  return (
    <Card data-rubric={r.id}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span>{t("detail.rubric")} #{r.id}</span>
          <StatusBadge tone={TONE[r.status] ?? "neutral"} label={label("rubricStatuses", r.status)} />
          <OriginBadge origin={r.origin} />
        </CardTitle>
        <p className="mt-1 text-xs text-muted">{label("surfaces", r.surface)} · <ScopeLabel scope={{ type: r.scope_type, id: r.scope_id }} /> · {date(r.created_at)}</p>
      </CardHeader>
      <CardContent>
        <div className="grid gap-5 md:grid-cols-2">
          <RubricFields rubric={r} />
          <section className="min-w-0 border-t border-border pt-4 md:border-l md:border-t-0 md:pl-5 md:pt-0">
            <h4 className="mb-1 text-xs font-medium text-muted">{t("detail.evidence")}</h4>
            {noEvidence(r.origin) ? <p className="text-xs text-muted">{noEvidence(r.origin)}</p> : <EvidenceSummary evidence={evidenceOf(r)} />}
          </section>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          {r.has_candidate && <p className="mr-auto text-xs text-muted">{t("rubrics.hasCandidate")} <Link href="/admin/rsi" className="font-medium text-accent hover:underline">{t("detail.back")}</Link></p>}
          <DecidingNote target={`rubric:${r.id}`} asking={asking} />
          {decisions.map((d) => (
            <DecideButton key={d} target={`rubric:${r.id}`} data-decision={d} variant={d === "reject" ? "outline" : "default"} className="pointer-coarse:h-11" onClick={() => onAsk(d)}>{t(`rubrics.${d}`)}</DecideButton>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
