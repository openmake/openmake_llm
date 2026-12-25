"use client";

/**
 * 작업 계획 세로 스테퍼 — 시안 07 "계획이 곧 진행 표시".
 *
 * 계획(plan)이 있으면 계획 단계마다 한 줄이고, 각 단계에 그 단계에서 기록된 실행 기록(plan_step_index)을 접어 둔다.
 * 계획이 없는 작업은 실행 기록 하나하나가 한 줄이다. 승인 대기는 지금 단계 안에 그린다(시안 "승인 카드는 그 단계 안에").
 * 상태는 서버가 준 값(노드 status · 작업 status)만 쓴다 — 단계별 소요 시간은 서버가 주지 않아 그리지 않는다.
 */
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Check, X } from "lucide-react";
import { Mark } from "@/components/brand/mark";
import { useTaskStepName } from "@/lib/task-step-name";
import { cn } from "@/lib/utils";
import { StepEntry } from "./task-outputs";
import { isTerminal, type ApiTaskStatus, type ApiTaskStep, type PlanStep, type PlanStepStatus } from "./task-model";

/** 한 줄의 표시 상태 — done 완료 · now 지금 · wait 멈춤(끝난 작업의 진행 중 단계) · blocked 막힘 · todo 시작 전 */
export type StepRowState = "done" | "now" | "wait" | "blocked" | "todo";

/** 활동 줄 캐릭터 크기(px) */
const ACTIVITY_MARK_SIZE = 16;

const INDICATOR: Record<StepRowState, string> = {
  done: "bg-fg-2 text-surface",
  now: "bg-accent text-accent-fg shadow-[0_0_0_4px_var(--accent-ring)]",
  wait: "bg-warn-soft text-warn",
  blocked: "bg-danger-soft text-danger",
  todo: "bg-surface-2 text-muted ring-1 ring-inset ring-border",
};

/** 계획이 있는 작업의 지금 단계 — 진행 중 노드 → 최근 기록의 노드(미완료일 때) → 첫 미완료 노드. 끝난 작업은 없음(-1). */
export function currentPlanIndex(plan: PlanStep[], steps: ApiTaskStep[], status: ApiTaskStatus): number {
  if (isTerminal(status) || plan.length === 0) return -1;
  const inProgress = plan.findIndex((s) => s.status === "in_progress");
  if (inProgress >= 0) return inProgress;
  for (let i = steps.length - 1; i >= 0; i--) {
    const idx = steps[i].plan_step_index;
    if (typeof idx === "number" && idx >= 0 && idx < plan.length) {
      if (plan[idx].status !== "completed") return idx;
      break;
    }
  }
  return plan.findIndex((s) => s.status !== "completed");
}

function planRowState(node: PlanStepStatus, isCurrent: boolean, terminal: boolean): StepRowState {
  if (node === "completed") return "done";
  if (node === "blocked") return "blocked";
  if (isCurrent) return "now";
  if (node === "in_progress") return terminal ? "wait" : "now";
  return "todo";
}

function Indicator({ state, n }: { state: StepRowState; n: number }) {
  return (
    <span aria-hidden className={cn("relative z-[1] grid h-6 w-6 place-items-center rounded-full text-[11.5px] font-semibold leading-none", INDICATOR[state])}>
      {state === "done" ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} /> : state === "blocked" ? <X className="h-3.5 w-3.5" strokeWidth={2.5} /> : n}
    </span>
  );
}

function Row({ n, state, stateLabel, last, label, children, logAside = false }: {
  n: number;
  state: StepRowState;
  stateLabel: string;
  last: boolean;
  label: ReactNode;
  children?: ReactNode;
  /** 넓은 폭에서 "실행 기록 N개" 를 줄 오른쪽 위에 둔다(StepLog aside) — 제목 · 기준 줄이 그 자리를 비운다 */
  logAside?: boolean;
}) {
  return (
    <li
      className="relative grid grid-cols-[28px_minmax(0,1fr)] items-start gap-3 px-4 py-3 sm:px-[18px]"
      aria-current={state === "now" ? "step" : undefined}
      data-step-state={state}
    >
      {/* 단계 사이 연결선 — 마지막 줄엔 없다 */}
      {!last && <span aria-hidden className="absolute bottom-[-12px] left-[29px] top-9 w-[1.5px] bg-border sm:left-[31px]" />}
      <Indicator state={state} n={n} />
      <div className="min-w-0">
        <span className="sr-only">{stateLabel} · </span>
        <div className={cn(logAside && "sm:pr-24")}>{label}</div>
        {children}
      </div>
    </li>
  );
}

/**
 * 실행 기록 묶음 — 접어 두고 지금 단계만 펼친다.
 * aside: 넓은 폭(sm 이상)에서는 펼침 단추를 줄 오른쪽 위(시안 v2 .x-step .r 자리)에 띄워 단계 줄이 낮아진다
 * (감사 AG4 — 단계 높이 103 → 시안 66). 펼친 목록은 종전처럼 제목 아래. 좁은 폭은 종전 그대로 아래 줄.
 */
function StepLog({ steps, label, defaultOpen, aside = false }: { steps: ApiTaskStep[]; label: string; defaultOpen?: boolean; aside?: boolean }) {
  if (steps.length === 0) return null;
  return (
    <details className={cn("group mt-2", aside && "sm:mt-0 sm:open:mt-2")} open={defaultOpen}>
      <summary
        className={cn(
          "inline-flex min-h-8 cursor-pointer items-center text-xs text-accent hover:underline",
          aside && "sm:absolute sm:right-[18px] sm:top-1.5",
        )}
      >
        {label}
      </summary>
      <ol className="mt-1 space-y-2 border-l border-border pl-3">
        {steps.map((s) => <StepEntry key={s.id} step={s} />)}
      </ol>
    </details>
  );
}

/** 지금 단계의 최근 활동 한 줄 — 가장 최근 실행 기록의 도구·종류. 실행 중일 때만 생각하는 캐릭터(시안 v2 16px, 장식)를 붙인다. */
function Activity({ step, running }: { step: ApiTaskStep | undefined; running: boolean }) {
  const t = useTranslations("agentTasks.page");
  const stepName = useTaskStepName();
  if (!step) return null;
  const type = step.step_type || step.type;
  const name = step.tool_name || (type && stepName(type));
  if (!name) return null;
  return (
    <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[13px] text-fg-2">
      {running && <Mark kind="core" state="thinking" size={ACTIVITY_MARK_SIZE} />}
      <span className="truncate">{t("lastActivity", { name })}</span>
    </p>
  );
}

export function TaskStepper({ plan, steps, status, approvals }: {
  plan: PlanStep[];
  steps: ApiTaskStep[];
  status: ApiTaskStatus;
  /** 지금 단계 안에 그릴 승인 카드(없으면 null) */
  approvals: ReactNode;
}) {
  const t = useTranslations("agentTasks");
  const terminal = isTerminal(status);
  const running = status === "running";
  const latest = steps[steps.length - 1];

  if (plan.length > 0) {
    const cur = currentPlanIndex(plan, steps, status);
    const unplanned = steps.filter((s) => typeof s.plan_step_index !== "number" || s.plan_step_index < 0 || s.plan_step_index >= plan.length);
    return (
      <>
        {/* 지금 단계가 없는데(모든 단계 완료 등) 승인을 기다리면 목록 위에 둔다 */}
        {cur < 0 && approvals && <div className="px-4 sm:px-[18px]">{approvals}</div>}
        <ol aria-label={t("page.planList")}>
          {plan.map((node, i) => {
            const state = planRowState(node.status, i === cur, terminal);
            const own = steps.filter((s) => s.plan_step_index === i);
            return (
              <Row
                key={i}
                n={i + 1}
                state={state}
                stateLabel={t(`page.nodeStatus.${node.status}`)}
                last={i === plan.length - 1}
                logAside={own.length > 0}
                label={(
                  <>
                    <p className={cn("text-sm font-medium leading-snug text-fg", state === "todo" && "text-fg-2")}>{node.text}</p>
                    {node.note && <p className="mt-0.5 text-[13px] leading-normal text-muted">{node.note}</p>}
                    {/* 시안 v2 — 기준 문구만 보인다. "완료 기준:" 접두는 화면 읽기 프로그램에만 */}
                    {node.doneWhen && (
                      <p className="mt-0.5 text-xs leading-normal text-muted">
                        <span className="sr-only">{t("page.doneWhen", { text: node.doneWhen })}</span>
                        <span aria-hidden="true">{node.doneWhen}</span>
                      </p>
                    )}
                  </>
                )}
              >
                {i === cur && <Activity step={latest} running={running} />}
                {i === cur && approvals}
                <StepLog steps={own} label={t("page.stepLog", { count: own.length })} defaultOpen={i === cur && own.length > 0 && !approvals} aside />
              </Row>
            );
          })}
        </ol>
        {unplanned.length > 0 && (
          <div className="border-t border-border px-4 pb-3 sm:px-[18px]">
            <StepLog steps={unplanned} label={t("page.unplannedLog", { count: unplanned.length })} />
          </div>
        )}
      </>
    );
  }

  // 계획이 없는 작업 — 실행 기록 하나가 한 줄. 진행 중이면 마지막 줄이 지금이다(승인 대기는 그 뒤 한 줄).
  const tail = !terminal && !approvals ? steps.length - 1 : -1;
  const rows = steps.length + (approvals ? 1 : 0);
  if (rows === 0) return <p className="px-4 py-6 text-center text-sm text-muted sm:px-[18px]">{t("noSteps")}</p>;
  return (
    <ol aria-label={t("stepsLabel", { count: steps.length })} className="max-h-[40rem] overflow-y-auto">
      {steps.map((s, i) => {
        const state: StepRowState = i === tail ? "now" : "done";
        return (
          <Row key={s.id} n={i + 1} state={state} stateLabel={t(state === "now" ? "page.nodeStatus.in_progress" : "page.nodeStatus.completed")} last={i === rows - 1}
            label={<StepEntry step={s} as="div" />}>
            {i === tail && running && <Activity step={s} running />}
          </Row>
        );
      })}
      {approvals && (
        <Row n={steps.length + 1} state="now" stateLabel={t("page.nodeStatus.in_progress")} last
          label={<p className="text-sm font-medium text-fg">{t("page.waitingApproval")}</p>}>
          {approvals}
        </Row>
      )}
    </ol>
  );
}
