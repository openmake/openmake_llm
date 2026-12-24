"use client";

/**
 * 계보 — 후보가 어느 루브릭과 스킬 판에서 나와 어떤 단계를 거쳤는지 그린다. 서버가 준 간선만 쓰고 화면에서 이어 붙이지 않는다.
 * 후보 상세가 이 그림을 쓰고, 계보 화면은 후보를 골라 본다.
 */
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, NativeSelect } from "@/components/ui/primitives";
import { RsiAdminApi, rsiKeys, type RsiCandidate, type RsiLineageEdge, type RsiLineageNode } from "@/lib/rsi-admin";
import { cn } from "@/lib/utils";
import { candidateHref } from "./candidate-queue";
import { Actor, CandidateStatusBadge, RsiEmpty, RsiQuery, UntrustedText, useRsiFormat } from "./rsi-ui";

/** 후보가 나온 곳에서 후보로 가는 간선 — 나머지는 승인 뒤 거친 단계다 */
const ORIGIN_KINDS: readonly string[] = ["proposed", "revised"];
/** 단계 이름만으로 무슨 일인지 아는 간선 */
const PLAIN_KINDS: readonly string[] = ["approved", "moved", "demoted"];

/** 후보가 다른 후보로 이어진 간선(낡은 판정을 다시 재기, 여러 지침 합치기) — 승인 단계가 아니다 */
const isSuccession = (e: RsiLineageEdge) => e.from.type === "candidate" && e.to.type === "candidate";
export const successorsOf = (id: string, edges: RsiLineageEdge[]) => edges.filter((e) => isSuccession(e) && e.from.id === id);

const distinct = (nodes: RsiLineageNode[]): RsiLineageNode[] => [...new Map(nodes.map((n) => [`${n.type} ${n.id}`, n])).values()];

/** 그림의 한 칸 — 첫 칸이 아니면 위 칸에서 내려오는 화살표가 붙는다 */
function Level({ first = false, current = false, children }: { first?: boolean; current?: boolean; children: ReactNode }) {
  return (
    <li>
      {!first && <ArrowDown className="mx-auto my-1 h-3.5 w-3.5 text-muted" aria-hidden />}
      <div className={cn("rounded-md border px-3 py-2", current ? "border-accent bg-accent-soft" : "border-border")}>{children}</div>
    </li>
  );
}

/** 이 후보의 앞이나 뒤에 있는 후보 */
function Succession({ side, edge: e }: { side: "before" | "after"; edge: RsiLineageEdge }) {
  const { label, date } = useRsiFormat();
  const other = side === "before" ? e.from : e.to;
  return (
    <div data-testid={`rsi-lineage-${side}`}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span>{label(`lineage.${side}`, e.kind)}</span>
        <Link href={candidateHref(other.id)} className="text-accent hover:underline">#{other.id}</Link>
        {other.status && <CandidateStatusBadge status={other.status} />}
      </p>
      <p className="text-xs text-muted">{date(e.at)} · <Actor by={e.by} /></p>
    </div>
  );
}

export function LineageGraph({ id, edges }: { id: string; edges: RsiLineageEdge[] }) {
  const { t, label, date } = useRsiFormat();
  if (edges.length === 0) return null;
  const isSelf = (n: RsiLineageNode) => n.type === "candidate" && n.id === id;
  const origins = distinct(edges.filter((e) => ORIGIN_KINDS.includes(e.kind)).map((e) => e.from));
  const self = edges.flatMap((e) => [e.from, e.to]).find(isSelf);
  const before = edges.filter((e) => isSuccession(e) && isSelf(e.to));
  const after = successorsOf(id, edges);
  // 앞뒤로 이어진 후보도 같은 루브릭에서 나왔다 — 두 번 적지 않는다
  const linked = new Set([id, ...before.map((e) => e.from.id), ...after.map((e) => e.to.id)]);
  const siblings = distinct(edges.filter((e) => e.kind === "proposed" && !linked.has(e.to.id)).map((e) => e.to));
  const steps = edges.filter((e) => !ORIGIN_KINDS.includes(e.kind) && !isSuccession(e));
  return (
    <ol data-testid="rsi-lineage" className="text-xs text-fg">
      {origins.length > 0 && (
        <Level first>
          <ul className="space-y-1">
            {origins.map((n) => (
              <li key={`${n.type} ${n.id}`}>
                {n.type === "rubric"
                  ? <>{t("detail.rubric")} #{n.id} <span className="text-muted">· {label("rubricStatuses", n.status)}</span></>
                  : <>{label("lineage.nodes", n.type)} <UntrustedText text={n.id} className="break-all font-mono text-muted" /></>}
              </li>
            ))}
          </ul>
          {siblings.length > 0 && (
            <div data-testid="rsi-lineage-siblings" className="mt-2 border-t border-border pt-2">
              <p className="text-xs text-muted">{t("lineage.siblings")}</p>
              <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                {siblings.map((n) => (
                  <li key={n.id} className="flex items-center gap-1">
                    <Link href={candidateHref(n.id)} className="text-accent hover:underline">#{n.id}</Link>
                    {n.status && <CandidateStatusBadge status={n.status} />}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Level>
      )}
      {before.length > 0 && (
        <Level first={origins.length === 0}>
          <div className="space-y-2">{before.map((e) => <Succession key={`${e.kind} ${e.from.id}`} side="before" edge={e} />)}</div>
        </Level>
      )}
      <Level first={origins.length + before.length === 0} current>
        <span aria-current="true" className="flex flex-wrap items-center gap-2 font-medium">
          {t("lineage.self", { id })} {self?.status && <CandidateStatusBadge status={self.status} />}
        </span>
      </Level>
      {steps.map((e, i) => (
        <Level key={i}>
          <p className="text-xs">{label("steps", e.to.status)}{!PLAIN_KINDS.includes(e.kind) && <span className="text-muted"> · {label("lineage.kinds", e.kind)}</span>}</p>
          <p className="text-xs text-muted">{date(e.at)} · <Actor by={e.by} /></p>
        </Level>
      ))}
      {after.map((e) => <Level key={`${e.kind} ${e.to.id}`}><Succession side="after" edge={e} /></Level>)}
    </ol>
  );
}

export function LineageView() {
  const { t, label } = useRsiFormat();
  const [picked, setPicked] = useState<string | null>(null);
  const query = useQuery({ queryKey: rsiKeys.candidates({}), queryFn: () => RsiAdminApi.candidates({}), staleTime: 0 });
  return (
    <RsiQuery query={query}>
      {({ candidates }) => {
        const candidate = candidates.find((c) => c.id === picked) ?? candidates[0];
        if (!candidate) return <RsiEmpty title={t("queue.empty")} hint={t("queue.emptyHint")} />;
        return (
          <div className="space-y-4">
            <NativeSelect className="w-auto max-w-full" aria-label={t("lineage.pick")} value={candidate.id} onChange={(e) => setPicked(e.target.value)}>
              {candidates.map((c) => <option key={c.id} value={c.id}>#{c.id} · {label("kinds", c.kind)} · {label("statuses", c.status)}</option>)}
            </NativeSelect>
            <PickedLineage key={candidate.id} candidate={candidate} />
          </div>
        );
      }}
    </RsiQuery>
  );
}

function PickedLineage({ candidate: { id, hypothesis } }: { candidate: RsiCandidate }) {
  const { t } = useRsiFormat();
  const query = useQuery({ queryKey: rsiKeys.candidate(id), queryFn: () => RsiAdminApi.candidate(id), staleTime: 0 });
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle><UntrustedText text={hypothesis} /></CardTitle>
        <Link href={candidateHref(id)} className="mt-1 inline-block text-xs font-medium text-accent hover:underline">{t("lineage.open")}</Link>
      </CardHeader>
      <CardContent>
        <RsiQuery query={query} missing={<p className="text-xs text-muted">{t("detail.notFound")}</p>}>
          {({ lineage }) => lineage && lineage.edges.length > 0
            ? <LineageGraph id={id} edges={lineage.edges} />
            : <p className="text-xs text-muted">{t("lineage.none")}</p>}
        </RsiQuery>
      </CardContent>
    </Card>
  );
}
