"use client";

/**
 * 정리 제안과 이슈 초안 — 사이클이 올린 것을 관리자가 받아들이거나 물린다. 결정하기 전에는 아무것도 바뀌지 않는다.
 *   · 정리 제안: 적용 중인 지침을 합치거나(새 초안 후보), 어긋나는 둘 가운데 하나나 쓰이지 않는 것을 강등한다
 *   · 이슈 초안: 글뿐이다. 서버도 이 화면도 밖으로 보내지 않으며, 사람이 읽고 복사해 간다
 */
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle, NativeSelect, StatusBadge, type StatusTone } from "@/components/ui/primitives";
import {
  isRsiConflict, RSI_IDLE_DAYS, RSI_SUGGESTION_STATUSES, RsiAdminApi, rsiKeys,
  type RsiSuggestion, type RsiSuggestionList, type RsiSuggestionMember, type RsiSuggestionOutcome,
} from "@/lib/rsi-admin";
import { notify } from "@/lib/toast";
import { DecideButton, DecidingNote, useRereadWhileDeciding } from "./deciding";
import { candidateHref } from "./candidate-queue";
import { FilteredCount, FocusKeeper } from "./focus-keeper";
import { Actor, CandidateStatusBadge, ReasonDialog, RsiEmpty, RsiQuery, ScopeLabel, UntrustedText, useRefusalText, useRsiFormat } from "./rsi-ui";

const OPEN = "open";
const TONE: Record<string, StatusTone> = { open: "accent", accepted: "success", dismissed: "neutral" };

/** 확인 창이 보일 것과 보낼 것 */
interface Asking {
  id: string;
  decision: "accept" | "dismiss";
  /** 충돌에서 강등할 쪽 */
  retire?: string;
  title: string;
  description: ReactNode;
  done: string;
  danger?: boolean;
}
type Ask = (asking: Asking) => void;

/** 목록과 결정 — 두 보기가 함께 쓴다 */
function Decisions({ label: name, status, onStatus, query, statuses, empty, emptyFiltered, onDecided, children }: {
  /** 목록의 이름 */
  label: string;
  status: string;
  onStatus: (status: string) => void;
  query: UseQueryResult<RsiSuggestionList | null>;
  /** 상태 이름의 문구 묶음 */
  statuses: string;
  empty: string;
  emptyFiltered: string;
  onDecided?: (outcome: RsiSuggestionOutcome | null) => void;
  children: (item: RsiSuggestion, ask: Ask, asking: boolean) => ReactNode;
}) {
  const { t, label } = useRsiFormat();
  const refusal = useRefusalText();
  const client = useQueryClient();
  const [asking, setAsking] = useState<Asking | null>(null);
  useRereadWhileDeciding(asking !== null);

  const decide = async (reason: string) => {
    if (!asking) return;
    onDecided?.(null);
    try {
      const outcome = await RsiAdminApi.decideSuggestion(asking.id, asking.decision, { reason, ...(asking.retire ? { retire: asking.retire } : {}) });
      onDecided?.(outcome);
      notify({ tone: "success", message: asking.done });
    } catch (e) {
      // 그사이 다른 관리자가 결정했거나 지침이 내려갔다 — 닫고 새 상태를 보인다
      if (!isRsiConflict(e)) throw e;
      notify({ tone: "error", message: refusal(e) });
    }
    setAsking((now) => (now === asking ? null : now));
    await client.invalidateQueries({ queryKey: rsiKeys.all });
  };

  return (
    <>
      <NativeSelect className="w-auto" aria-label={t("queue.status")} value={status} onChange={(e) => onStatus(e.target.value)}>
        {RSI_SUGGESTION_STATUSES.map((s) => <option key={s} value={s}>{label(statuses, s)}</option>)}
        <option value="">{t("queue.allStatuses")}</option>
      </NativeSelect>
      <FilteredCount filter={status} query={query} count={({ suggestions }) => suggestions.length} />
      <FocusKeeper as="section" label={name} className="space-y-4">
        <RsiQuery query={query}>
          {({ suggestions }) => suggestions.length === 0
            ? <RsiEmpty title={status === OPEN ? empty : emptyFiltered} />
            : <>{suggestions.map((s) => children(s, setAsking, asking !== null))}</>}
        </RsiQuery>
      </FocusKeeper>
      {asking && (
        <ReasonDialog target={`suggestion:${asking.id}`} title={asking.title} description={asking.description} confirmLabel={asking.title} danger={asking.danger} onClose={() => setAsking(null)} onConfirm={decide} />
      )}
    </>
  );
}

/** 카드의 머리와 결정 기록 */
function SuggestionCard({ item: s, title, statuses, reasons, idleDays = RSI_IDLE_DAYS, children }: {
  item: RsiSuggestion;
  title: ReactNode;
  statuses: string;
  /** 까닭의 문구 묶음 */
  reasons: string;
  idleDays?: number;
  children: ReactNode;
}) {
  const { t, label, date } = useRsiFormat();
  const why = (code: string) => (t.has(`${reasons}.${code}`) ? t(`${reasons}.${code}`, { days: idleDays }) : code);
  return (
    <Card data-suggestion={s.id}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-words">{title}</span>
          <StatusBadge tone={TONE[s.status] ?? "neutral"} label={label(statuses, s.status)} />
        </CardTitle>
        <p className="mt-1 text-xs text-muted">
          #{s.id} · {label("surfaces", s.surface)} · {s.scope ? <ScopeLabel scope={s.scope} /> : t("suggestions.manyScopes")} · {date(s.created_at)}
        </p>
        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-sm text-fg-2">{s.reasons.map((code) => <li key={code}><UntrustedText text={why(code)} /></li>)}</ul>
      </CardHeader>
      <CardContent className="space-y-4">
        {children}
        {s.decided_at && (
          <div data-testid="rsi-decided" className="border-t border-border pt-3 text-xs text-muted">
            <p>{t("suggestions.decidedAt", { time: date(s.decided_at) })} · <Actor by={s.decided_by} /></p>
            {s.note && <p className="mt-1 text-fg-2"><UntrustedText text={s.note} /></p>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Footer({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">{children}</div>;
}

const GUIDANCE_TEXT = "mt-2 rounded-md bg-surface-2 px-3 py-2 font-mono text-xs leading-relaxed text-fg";

/* ── 정리 제안 ───────────────────────────────────────────── */

export function SuggestionsView() {
  const { t } = useRsiFormat();
  const [status, setStatus] = useState<string>(OPEN);
  /** 방금 합치기를 받아들여 생긴 후보 — 결정한 제안은 "결정 대기" 목록에서 빠지므로 길을 여기에 남긴다 */
  const [created, setCreated] = useState<string | null>(null);
  const query = useQuery({ queryKey: rsiKeys.suggestions(status), queryFn: () => RsiAdminApi.suggestions(status), staleTime: 0, placeholderData: keepPreviousData });
  return (
    <div className="space-y-4">
      <p className="text-sm text-fg-2">{t("suggestions.help")}</p>
      {created && (
        <p role="status" data-testid="rsi-merged" className="rounded-md bg-accent-soft px-3 py-2 text-sm text-fg">
          {t("suggestions.merged")} <Link href={candidateHref(created)} className="font-medium text-accent hover:underline">{t("actions.openNext", { id: created })}</Link>
        </p>
      )}
      <Decisions label={t("views.suggestions")} status={status} onStatus={setStatus} query={query} statuses="suggestions.statuses" empty={t("suggestions.empty")} emptyFiltered={t("suggestions.emptyFiltered")}
        onDecided={(outcome) => setCreated(outcome?.result_candidate_id ?? null)}>
        {(s, ask, asking) => <GuidanceSuggestion key={s.id} item={s} idleDays={query.data?.idle_days} ask={ask} asking={asking} />}
      </Decisions>
    </div>
  );
}

function GuidanceSuggestion({ item: s, idleDays, ask, asking }: { item: RsiSuggestion; idleDays?: number; ask: Ask; asking: boolean }) {
  const { t, label } = useRsiFormat();
  const open = s.status === OPEN;
  const demote = (m: RsiSuggestionMember) => ask({
    id: s.id, decision: "accept", ...(s.kind === "conflict" ? { retire: m.candidate_id } : {}), danger: true,
    title: t("suggestions.demote", { id: m.candidate_id }), done: t("suggestions.demoteDone"),
    description: <><p>{t("suggestions.demoteConfirm")}</p><UntrustedText text={m.content} className={`block ${GUIDANCE_TEXT}`} /></>,
  });
  // 여기서 강등한 지침은 거부 원장에 남지 않게 `expired` 로 닫힌다. 서버가 어느 쪽인지 적지 않았으면, 닫힌 것이 하나뿐일 때 그것이 강등한 쪽이다
  const closed = s.status === "accepted" && s.kind !== "merge" ? s.members.filter((m) => m.status === "expired") : [];
  const demoted = s.retired_candidate_id ?? (closed.length === 1 ? closed[0].candidate_id : null);
  const members = (
    <ul className={s.kind === "conflict" ? "grid gap-3 md:grid-cols-2" : "space-y-3"}>
      {s.members.map((m) => (
        <li key={m.candidate_id} data-member={m.candidate_id} className="flex min-w-0 flex-col rounded-md border border-border px-3 py-2.5">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <Link href={candidateHref(m.candidate_id)} className="font-medium text-accent hover:underline">#{m.candidate_id}</Link>
            <CandidateStatusBadge status={m.candidate_id === demoted ? "demoted" : m.status} />
            <span className="text-muted">{label("kinds", m.kind)}</span>
            {m.target && <UntrustedText text={m.target} className="break-all font-mono text-muted" />}
            {!s.scope && <ScopeLabel scope={m.scope} />}
          </p>
          <UntrustedText text={m.content} className={`block ${GUIDANCE_TEXT}`} />
          {open && s.kind === "conflict" && (
            <div className="mt-auto pt-3"><DecideButton target={`suggestion:${s.id}`} size="sm" variant="danger" data-decision="accept" className="pointer-coarse:h-11" onClick={() => demote(m)}>{t("suggestions.demote", { id: m.candidate_id })}</DecideButton></div>
          )}
        </li>
      ))}
    </ul>
  );
  const [only] = s.members;
  return (
    <SuggestionCard item={s} title={label("suggestions.kinds", s.kind)} statuses="suggestions.statuses" reasons="suggestions.reasons" idleDays={idleDays}>
      {s.draft ? (
        <div className="grid gap-5 md:grid-cols-2">
          <section className="min-w-0">
            <h4 className="mb-2 text-xs font-medium text-muted">{t("suggestions.originals")}</h4>
            {members}
          </section>
          <section data-testid="rsi-merge-draft" className="min-w-0 border-t border-border pt-4 md:border-l md:border-t-0 md:pl-5 md:pt-0">
            <h4 className="text-xs font-medium text-muted">{t("suggestions.draft")}</h4>
            <UntrustedText text={s.draft.content} className={`block ${GUIDANCE_TEXT}`} />
            {s.draft.hypothesis && <p className="mt-2 text-sm text-fg-2"><UntrustedText text={s.draft.hypothesis} /></p>}
            <Generator model={s.draft.generator_model} />
          </section>
        </div>
      ) : members}
      {s.result_candidate_id && <p className="text-sm"><Link href={candidateHref(s.result_candidate_id)} className="font-medium text-accent hover:underline">{t("actions.openNext", { id: s.result_candidate_id })}</Link></p>}
      {open && (
        <Footer>
          <DecidingNote target={`suggestion:${s.id}`} asking={asking} />
          {s.kind === "merge" && s.draft && (
            <DecideButton target={`suggestion:${s.id}`} data-decision="accept" className="pointer-coarse:h-11" onClick={() => ask({
              id: s.id, decision: "accept", title: t("suggestions.merge"), done: t("suggestions.mergeDone"), description: <p>{t("suggestions.mergeConfirm")}</p>,
            })}>{t("suggestions.merge")}</DecideButton>
          )}
          {s.kind === "retire" && only && <DecideButton target={`suggestion:${s.id}`} variant="danger" data-decision="accept" className="pointer-coarse:h-11" onClick={() => demote(only)}>{t("suggestions.demote", { id: only.candidate_id })}</DecideButton>}
          <DecideButton target={`suggestion:${s.id}`} variant="outline" data-decision="dismiss" className="pointer-coarse:h-11" onClick={() => ask({
            id: s.id, decision: "dismiss", title: t("suggestions.dismiss"), done: t("suggestions.dismissDone"), description: <p>{t("suggestions.dismissConfirm")}</p>,
          })}>{t("suggestions.dismiss")}</DecideButton>
        </Footer>
      )}
    </SuggestionCard>
  );
}

function Generator({ model }: { model: string | null }) {
  const { t } = useRsiFormat();
  return model ? <p className="mt-2 text-xs text-muted">{t("detail.generator")} <UntrustedText text={model} className="break-all font-mono" /></p> : null;
}

/* ── 이슈 초안 ───────────────────────────────────────────── */

export function IssueDraftsView() {
  const { t } = useRsiFormat();
  const [status, setStatus] = useState<string>(OPEN);
  const query = useQuery({ queryKey: rsiKeys.issueDrafts(status), queryFn: () => RsiAdminApi.issueDrafts(status), staleTime: 0, placeholderData: keepPreviousData });
  return (
    <div className="space-y-4">
      <p className="text-sm text-fg-2">{t("issues.help")}</p>
      <Decisions label={t("views.issues")} status={status} onStatus={setStatus} query={query} statuses="issues.statuses" empty={t("issues.empty")} emptyFiltered={t("issues.emptyFiltered")}>
        {(s, ask, asking) => <IssueDraft key={s.id} item={s} ask={ask} asking={asking} />}
      </Decisions>
    </div>
  );
}

function IssueDraft({ item: s, ask, asking }: { item: RsiSuggestion; ask: Ask; asking: boolean }) {
  const { t } = useRsiFormat();
  return (
    <SuggestionCard item={s} title={s.issue ? <UntrustedText text={s.issue.title} /> : t("issues.untitled")} statuses="issues.statuses" reasons="issues.reasons">
      {s.rubric_id && <p className="text-xs text-muted">{t("detail.rubric")} #{s.rubric_id}</p>}
      {s.issue ? (
        <>
          <p className="rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">{t("issues.readFirst")}</p>
          {/* 마크다운을 그리지 않는다 — 옮겨 적을 글 그대로 보인다 */}
          <UntrustedText text={s.issue.body} className="block rounded-md bg-surface-2 px-3 py-2 text-sm leading-relaxed text-fg" />
          <Generator model={s.issue.generator_model} />
          <div className="flex flex-wrap gap-2">
            <CopyText text={s.issue.title} label={t("issues.copyTitle")} />
            <CopyText text={s.issue.body} label={t("issues.copyBody")} />
          </div>
        </>
      ) : <p className="text-sm text-muted">{t("issues.erased")}</p>}
      {s.status === OPEN && (
        <Footer>
          <DecidingNote target={`suggestion:${s.id}`} asking={asking} />
          <DecideButton target={`suggestion:${s.id}`} data-decision="accept" className="pointer-coarse:h-11" onClick={() => ask({
            id: s.id, decision: "accept", title: t("issues.accept"), done: t("issues.acceptDone"), description: <p>{t("issues.acceptConfirm")}</p>,
          })}>{t("issues.accept")}</DecideButton>
          <DecideButton target={`suggestion:${s.id}`} variant="outline" data-decision="dismiss" className="pointer-coarse:h-11" onClick={() => ask({
            id: s.id, decision: "dismiss", danger: true, title: t("suggestions.dismiss"), done: t("issues.dismissDone"), description: <p>{t("issues.dismissConfirm")}</p>,
          })}>{t("suggestions.dismiss")}</DecideButton>
        </Footer>
      )}
    </SuggestionCard>
  );
}

function CopyText({ text, label }: { text: string; label: string }) {
  const { t } = useRsiFormat();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      notify({ tone: "success", message: t("issues.copied") });
    } catch {
      notify({ tone: "error", message: t("issues.copyFailed") });
    }
  };
  return <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={() => void copy()}><Copy className="h-3.5 w-3.5" aria-hidden /> {label}</Button>;
}
