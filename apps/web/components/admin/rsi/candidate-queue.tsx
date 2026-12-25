"use client";

/**
 * 후보 큐 — 상태·범위·표면으로 거른다. 순서는 서버가 정한다(승인 대기 → 평가 전·중 → 승인됨 → 끝남).
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Card, Input, NativeSelect, Table, Td, Th } from "@/components/ui/primitives";
import { RSI_SCOPE_TYPES, RSI_STATUSES, RSI_SURFACES, RsiAdminApi, rsiKeys, type RsiCandidate, type RsiCandidateFilter } from "@/lib/rsi-admin";
import { cn } from "@/lib/utils";
import { CandidateWrite } from "./candidate-write";
import { FilteredCount, FocusKeeper, focusIsNowhere } from "./focus-keeper";
import { CandidateStatusBadge, OriginBadge, PausedBadge, RsiEmpty, RsiQuery, ScopeLabel, UntrustedText, useRsiFormat, VerdictBadge } from "./rsi-ui";

/** 후보 상세 주소 — 뒤로 가기와 링크 공유가 되게 주소에 둔다 */
export const candidateHref = (id: string): string => `/admin/rsi?candidate=${encodeURIComponent(id)}`;

export function CandidateQueue({ filter, onFilter, returnTo }: {
  filter: RsiCandidateFilter;
  onFilter: (next: RsiCandidateFilter) => void;
  /** 방금 보고 온 후보 — 목록이 그 줄로 초점을 되돌린다 */
  returnTo?: string | null;
}) {
  const { t, label, int } = useRsiFormat();
  const query = useQuery({
    queryKey: rsiKeys.candidates(filter), queryFn: () => RsiAdminApi.candidates(filter), staleTime: 0, placeholderData: keepPreviousData,
  });
  const list = useRef<HTMLDivElement>(null);
  const returned = useRef(!returnTo);
  // 줄이 없으면 목록이 받는다. 앞서 읽은 목록에만 있던 줄이 다시 읽은 뒤 빠질 때도 그렇다(FocusKeeper)
  useEffect(() => {
    if (returned.current || query.isPending) return;
    returned.current = true;
    if (!focusIsNowhere()) return;
    const row = [...list.current!.querySelectorAll<HTMLElement>("[data-candidate]")].find((e) => e.dataset.candidate === returnTo);
    (row?.querySelector("a") ?? list.current!.querySelector<HTMLElement>("section"))?.focus();
  }, [returnTo, query.isPending]);
  const counts = query.data?.counts;
  // `<유형>` 또는 `<유형>:<id>` — id 에도 `:` 이 들어간다
  const [scopeType, ...scopeRest] = (filter.scope ?? "").split(":");
  const [scopeId, setScopeId] = useState(scopeRest.join(":"));
  const setScope = (type: string, id: string) => onFilter({ ...filter, scope: type && id.trim() ? `${type}:${id.trim()}` : type || undefined });
  const filtered = Boolean(filter.status || filter.scope || filter.surface);

  return (
    <div ref={list} className="space-y-4">
      <CandidateWrite />
      <div className="flex flex-wrap items-end gap-2">
        <NativeSelect className="w-auto" aria-label={t("queue.status")} value={filter.status ?? ""} onChange={(e) => onFilter({ ...filter, status: e.target.value || undefined })}>
          <option value="">{t("queue.allStatuses")}</option>
          {RSI_STATUSES.map((s) => <option key={s} value={s}>{counts ? t("queue.withCount", { name: label("statuses", s), count: int(counts[s] ?? 0) }) : label("statuses", s)}</option>)}
        </NativeSelect>
        <NativeSelect className="w-auto" aria-label={t("queue.surface")} value={filter.surface ?? ""} onChange={(e) => onFilter({ ...filter, surface: e.target.value || undefined })}>
          <option value="">{t("queue.allSurfaces")}</option>
          {RSI_SURFACES.map((s) => <option key={s} value={s}>{label("surfaces", s)}</option>)}
        </NativeSelect>
        <NativeSelect className="w-auto" aria-label={t("queue.scope")} value={scopeType} onChange={(e) => { setScopeId(""); setScope(e.target.value, ""); }}>
          <option value="">{t("queue.allScopes")}</option>
          {RSI_SCOPE_TYPES.map((s) => <option key={s} value={s}>{label("scopeTypes", s)}</option>)}
        </NativeSelect>
        {scopeType && (
          <form className="min-w-0 flex-[0_1_16rem]" onSubmit={(e) => { e.preventDefault(); setScope(scopeType, scopeId); }}>
            <Input aria-label={t("queue.scopeId")} placeholder={t("queue.scopeIdPlaceholder")} value={scopeId}
              onChange={(e) => setScopeId(e.target.value)} onBlur={() => setScope(scopeType, scopeId)} />
          </form>
        )}
      </div>
      <FilteredCount filter={JSON.stringify(filter)} query={query} count={({ candidates }) => candidates.length} />
      <FocusKeeper as="section" label={t("views.queue")}>
        <RsiQuery query={query}>
          {({ candidates }) => candidates.length === 0
            ? <RsiEmpty title={t(filtered ? "queue.emptyFiltered" : "queue.empty")} hint={filtered ? undefined : t("queue.emptyHint")} />
            : <QueueTable candidates={candidates} />}
        </RsiQuery>
      </FocusKeeper>
    </div>
  );
}

function QueueTable({ candidates }: { candidates: RsiCandidate[] }) {
  const { t, label, date } = useRsiFormat();
  return (
    <Card>
      <Table>
        <thead>
          <tr>
            <Th>{t("queue.th.proposal")}</Th><Th>{t("queue.th.scope")}</Th><Th>{t("queue.th.status")}</Th><Th>{t("queue.th.verdict")}</Th>
            <Th>{t("queue.th.created")}</Th><Th>{t("queue.th.expires")}</Th>
          </tr>
        </thead>
        <tbody>
          {candidates.map((c) => (
            // 결정을 기다리는 줄은 왼쪽 선으로 가린다 — 줄 바탕을 물들이면 어두운 테마에서 그 위 상태 배지의 대비가 4.5 아래로 떨어진다
            <tr key={c.id} data-candidate={c.id} className={cn("hover:bg-surface-2", c.status === "gated" && "[&>td:first-child]:shadow-[inset_3px_0_0_var(--accent)]")}>
              <Td className="min-w-64">
                <Link href={candidateHref(c.id)} className="font-medium text-fg hover:text-accent hover:underline"><UntrustedText text={c.hypothesis} /></Link>
                <span className="mt-0.5 block text-xs text-muted">{label("kinds", c.kind)} · {label("surfaces", c.surface)} <OriginBadge origin={c.origin} /></span>
              </Td>
              <Td><ScopeLabel scope={c.scope} /></Td>
              <Td className="whitespace-nowrap">
                <CandidateStatusBadge status={c.status} /> <PausedBadge at={c.paused_at} />
                {c.status === "canary" && c.step && <span className="mt-1 block text-xs text-muted">{label("steps", c.step)}</span>}
              </Td>
              <Td className="whitespace-nowrap">{c.verdict ? <><VerdictBadge value={c.verdict} group="verdicts" />{c.judgment_outdated && <span className="mt-1 block text-xs text-warn">{t("queue.outdated")}</span>}</> : <span className="text-xs text-muted">{t("queue.notJudged")}</span>}</Td>
              <Td className="min-w-24 text-xs">{date(c.created_at)}</Td>
              <Td className="min-w-24 text-xs">{date(c.expires_at)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}
