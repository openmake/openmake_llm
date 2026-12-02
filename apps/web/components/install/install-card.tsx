"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, PackagePlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { InstallReviewAction } from "./install-review-action";
import { getInstallPlan } from "@/lib/install-api";
import {
  COMPONENT_KINDS,
  componentsOf,
  installPlanPath,
  planState,
  versionLabel,
  type AppliedPlan,
  type InstallComponentKind,
  type InstallPlanView,
} from "@/lib/install-plan";
import { InstallDialog } from "./install-dialog";
import { useConnectionPolling } from "./use-connection-polling";

type CardState =
  | { at: "loading" }
  | { at: "plan"; plan: InstallPlanView }
  /** 남의 계획이거나 지워졌거나 로그인 전 — 카드로 그릴 것이 없다 */
  | { at: "text" }
  | { at: "expired" }
  | { at: "link" };

const TEXT_STATUS: ReadonlySet<number> = new Set([401, 403, 404]);
const EXPIRED_STATUS = 410;

function failedState(e: unknown): CardState {
  const status = (e as { status?: unknown } | null)?.status;
  if (status === EXPIRED_STATUS) return { at: "expired" };
  return typeof status === "number" && TEXT_STATUS.has(status) ? { at: "text" } : { at: "link" };
}

function countsOf(plan: InstallPlanView): { kind: InstallComponentKind; count: number }[] {
  let counts: { kind: InstallComponentKind; count: number }[];
  if (plan.status === "ready") {
    // 원본과 다르다고 적을 때는 다른 것만 센다
    const onlyChanged = planState(plan) === "differs";
    counts = COMPONENT_KINDS.map((kind) => ({
      kind,
      count: componentsOf(plan, kind).filter((c) => c.selected && !c.blocked && (!onlyChanged || c.change === "changed")).length,
    }));
  } else {
    const { result } = plan as AppliedPlan;
    counts = [
      { kind: "skill", count: result.skills.length },
      { kind: "agent", count: result.agents.length },
      { kind: "mcp", count: result.mcpServers.length },
    ];
  }
  return counts.filter((c) => c.count > 0);
}

/** 카드가 보이는 동안 연결 상태를 따라간다 — 대화상자가 열려 있으면 대화상자가 맡는다 */
function ConnectionWatcher({ plan, onPlan }: { plan: AppliedPlan; onPlan: (plan: AppliedPlan) => void }) {
  useConnectionPolling(plan, onPlan);
  return null;
}

function CardBody({ plan, onOpen }: { plan: InstallPlanView; onOpen: () => void }) {
  const t = useTranslations("install");
  const applied = plan.status === "applied";
  const name = applied ? plan.result.name : plan.extension.name;
  const version = versionLabel(applied ? plan.result.version : plan.extension.version);
  const parts = countsOf(plan).map((c) => `${t(`kinds.${c.kind}`)} ${c.count}`);
  const states = applied ? [...new Set(plan.connections.map((c) => c.state))].map((s) => t(`connection.state.${s}`)) : [];
  const Icon = applied ? CheckCircle2 : PackagePlus;
  return (
    <span
      data-testid="install-card"
      data-status={plan.status}
      className="my-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-surface-2 px-3.5 py-3 text-sm"
    >
      <Icon className={`h-5 w-5 shrink-0 ${applied ? "text-success" : "text-accent"}`} aria-hidden="true" />
      <span className="min-w-0 flex-1 basis-40">
        <span className="block break-all font-semibold text-fg">
          {name} {version && <span className="font-mono text-xs font-normal text-muted">{version}</span>}
        </span>
        <span className="mt-0.5 block break-words text-xs text-muted">
          {[applied ? t("card.installed") : t(`mode.${planState(plan)}`), ...parts, ...states].join(" · ")}
        </span>
      </span>
      <InstallReviewAction
        planId={plan.id}
        isResult={applied}
        label={applied ? t("card.showResult") : t(`card.review.${planState(plan)}`)}
        onOpen={onOpen}
      />
    </span>
  );
}

/** 답변 속 설치 계획 링크 — 카드로 보이고, 그 자리에서 확인하고 설치한다 */
export function InstallPlanCard({ planId, children }: { planId: string; children: ReactNode }) {
  const t = useTranslations("install.card");
  const [state, setState] = useState<CardState>({ at: "loading" });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    getInstallPlan(planId, { redirectOnUnauthorized: false }).then(
      (plan) => live && setState({ at: "plan", plan }),
      (e) => live && setState(failedState(e)),
    );
    return () => {
      live = false;
    };
  }, [planId]);

  switch (state.at) {
    case "loading":
    case "text":
      return <span>{children}</span>;
    case "expired":
      return (
        <span>
          {children} <span className="text-xs text-muted">({t("expired")})</span>
        </span>
      );
    case "link":
      return (
        <a href={installPlanPath(planId)} className="break-all text-accent underline underline-offset-2 hover:text-accent-hover">
          {children}
        </a>
      );
    case "plan": {
      const { plan } = state;
      const showPlan = (next: InstallPlanView) => setState({ at: "plan", plan: next });
      return (
        <>
          <CardBody plan={plan} onOpen={() => setOpen(true)} />
          {plan.status === "applied" && !open && <ConnectionWatcher plan={plan} onPlan={showPlan} />}
          {open && createPortal(<InstallDialog open onClose={() => setOpen(false)} plan={plan} onPlan={showPlan} />, document.body)}
        </>
      );
    }
  }
}
