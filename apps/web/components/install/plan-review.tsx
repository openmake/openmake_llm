"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge, Button } from "@/components/ui/primitives";
import { permissionLabelKey } from "@/lib/extension-permission-state";
import {
  applyBody,
  canApply,
  componentsOf,
  defaultSelection,
  missingInputs,
  needsReplan,
  overLimit,
  planState,
  revisionLabel,
  selectionCounts,
  sourceHref,
  versionLabel,
  willBeRemoved,
  type ApplyBody,
  type InstallComponent,
  type InstallComponentKind,
  type InstallFailure,
  type InstallValues,
  type PlanState,
  type ReadyPlan,
} from "@/lib/install-plan";
import { ComponentRow } from "./component-row";
import { FailureBox, NoticeList } from "./install-messages";

const NO_KEYS: ReadonlySet<string> = new Set();
const STATE_TONES = { install: "accent", update: "warn", current: "neutral", differs: "warn" } as const satisfies Record<PlanState, string>;

function PlanHeader({ plan }: { plan: ReadyPlan }) {
  const t = useTranslations("install");
  const { extension, source, existing } = plan;
  const state = planState(plan);
  const href = sourceHref(source.address);
  const version = versionLabel(extension.version);
  const revision = revisionLabel(plan);
  const from = existing && state === "update" ? versionLabel(existing.version) : "";
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="break-all text-base font-semibold text-fg">{extension.name}</h3>
        {version && <span className="font-mono text-xs text-muted">{version}</span>}
        <Badge tone={STATE_TONES[state]}>{t(`mode.${state}`)}</Badge>
      </div>
      {extension.description && <p className="mt-1 break-words text-sm text-fg-2">{extension.description}</p>}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted">{t("source")}</dt>
        <dd className="min-w-0 break-all font-mono text-fg-2">
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
              {source.address}
            </a>
          ) : (
            source.address
          )}
        </dd>
        {revision && (
          <>
            <dt className="text-muted">{t("revision")}</dt>
            <dd className="min-w-0 break-all font-mono text-fg-2">{revision}</dd>
          </>
        )}
      </dl>
      {from && version && from !== version && <p className="mt-2 text-xs text-fg-2">{t("updateNote", { from, to: version })}</p>}
      {state === "current" && <p className="mt-2 text-xs text-fg-2">{t("currentNote")}</p>}
      {state === "differs" && <p className="mt-2 text-xs text-fg-2">{t("currentChangedNote")}</p>}
    </div>
  );
}

/** 번들이 선언한 권한 — 선언이 없으면(집행도 없다) 그리지 않는다 */
function PermissionNote({ plan }: { plan: ReadyPlan }) {
  const t = useTranslations("install.permissions");
  const tl = useTranslations("extensions.permissions");
  const { requested, blocked } = plan.permissions;
  if (requested === null) return null;
  const labels = (list: readonly string[]) =>
    list.map((p) => {
      const key = permissionLabelKey(p);
      return key ? tl(key) : p;
    }).join(", ");
  return (
    <div className="rounded-lg border border-border px-3 py-2.5 text-xs text-fg-2">
      <p>
        <span className="text-muted">{t("requested")}</span> {requested.length > 0 ? labels(requested) : t("none")}
      </p>
      {blocked.length > 0 && <p className="mt-1 text-warn">{t("blocked", { list: labels(blocked) })}</p>}
    </div>
  );
}

/** 설치 내용 확인 — 고르고, 채우고, 한 번 누른다 */
export function PlanReview({
  plan,
  busy,
  failure,
  cancelLabel,
  onApply,
  onCancel,
  onReplan,
}: {
  plan: ReadyPlan;
  busy: boolean;
  failure: InstallFailure | null;
  cancelLabel: string;
  onApply: (body: ApplyBody) => void;
  onCancel: () => void;
  onReplan: () => void;
}) {
  const t = useTranslations("install");
  const [selected, setSelected] = useState(() => defaultSelection(plan));
  const [values, setValues] = useState<InstallValues>({});
  const counts = selectionCounts(plan, selected);
  const over = overLimit(counts);
  const missing = missingInputs(plan, selected, values);
  const removed = willBeRemoved(plan, selected);
  const ready = canApply(plan, selected, values) && !busy;
  // 서버가 되돌려 준 빈 칸(화면 판정과 어긋날 때)도 함께 표시한다
  const missingKeys = new Map<string, Set<string>>();
  for (const m of failure?.missing ?? []) missingKeys.set(m.componentId, (missingKeys.get(m.componentId) ?? new Set()).add(m.key));

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const setValue = (id: string, key: string, value: string) =>
    setValues((prev) => ({ ...prev, [id]: { ...prev[id], [key]: value } }));
  /** 한 종류를 모두 고르거나 모두 푼다 — 상한을 넘는 만큼은 고르지 않는다 */
  const toggleKind = (kind: InstallComponentKind, all: readonly InstallComponent[], clear: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const c of all) next.delete(c.id);
      if (!clear) for (const c of all.filter((x) => !x.blocked).slice(0, plan.maxSelected[kind])) next.add(c.id);
      return next;
    });

  const problems = [
    ...(selected.size === 0 ? [t("pickOne")] : []),
    ...over.map((c) => t("tooMany", { kind: t(`kinds.${c.kind}`), max: c.max, count: c.selected })),
    ...(missing.length > 0 ? [t("fillRequired", { keys: missing.map((m) => m.key).join(", ") })] : []),
  ];

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onApply(applyBody(plan, selected, values));
      }}
    >
      <PlanHeader plan={plan} />
      <NoticeList notices={plan.notices} />
      <PermissionNote plan={plan} />

      {counts.map(({ kind, total, selected: picked }) => {
        const all = componentsOf(plan, kind) as InstallComponent[];
        const open = all.filter((c) => !c.blocked).length;
        const clear = picked > 0;
        return (
          <section key={kind} aria-label={t(`kinds.${kind}`)}>
            <div className="mb-1.5 flex items-center justify-between gap-3">
              <h4 className="text-sm font-semibold text-fg">
                {t(`kinds.${kind}`)} <span className="text-xs font-normal text-muted">{t("selectedOf", { selected: picked, total })}</span>
              </h4>
              {open > 1 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => toggleKind(kind, all, clear)}
                  className="text-xs text-accent hover:underline disabled:opacity-50"
                >
                  {clear ? t("selectNone") : t("selectAll")}
                </button>
              )}
            </div>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {all.map((c) => (
                <ComponentRow
                  key={c.id}
                  planId={plan.id}
                  component={c}
                  showChange={plan.mode !== "install"}
                  checked={selected.has(c.id)}
                  disabled={busy}
                  values={values[c.id] ?? {}}
                  missingKeys={missingKeys.get(c.id) ?? NO_KEYS}
                  onToggle={toggle}
                  onValue={setValue}
                />
              ))}
            </ul>
          </section>
        );
      })}

      {removed.length > 0 && (
        <p className="rounded-lg bg-warn-soft px-3 py-2.5 text-xs text-warn">
          {t("willRemove", { names: removed.map((c) => c.name).join(", ") })}
        </p>
      )}

      {failure && (
        <FailureBox failure={failure}>
          {needsReplan(failure.code) && (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onReplan}>
              {t("replan")}
            </Button>
          )}
        </FailureBox>
      )}

      {/* 목록이 길어도 누를 것과 막힌 이유가 늘 보인다. 스크롤 영역의 안쪽 여백(--install-inset)만큼 내려야 그 틈으로 목록이 비치지 않는다 */}
      <div className="sticky bottom-[calc(var(--install-inset,0rem)*-1)] flex flex-wrap items-center justify-end gap-x-3 gap-y-2 border-t border-border bg-surface py-3">
        <p role="status" className="min-w-0 flex-1 text-xs text-muted">
          {problems.join(" ")}
        </p>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}>
          {cancelLabel}
        </Button>
        <Button type="submit" size="sm" disabled={!ready}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {busy ? t("applying") : t(`apply.${plan.mode}`)}
        </Button>
      </div>
    </form>
  );
}
