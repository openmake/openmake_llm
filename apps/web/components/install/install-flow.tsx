"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/primitives";
import { RetryButton } from "@/components/ui/retry-button";
import { applyInstallPlan, createInstallPlan, discardInstallPlan, getInstallPlan } from "@/lib/install-api";
import {
  installFailure,
  needsReplan,
  replanTarget,
  type AppliedPlan,
  type ApplyBody,
  type InstallChoice,
  type InstallChoices,
  type InstallFailure,
  type InstallPlanView,
  type InstallTarget,
  type ReadyPlan,
} from "@/lib/install-plan";
import { AddressStep, maybePrivateSource, TokenField } from "./address-step";
import { ChoiceStep } from "./choice-step";
import { FailureBox } from "./install-messages";
import { InstallResult } from "./install-result";
import { PlanReview } from "./plan-review";

/** 계획을 만든 근거 — 같은 것으로 다시 만들 때 쓴다 */
interface Origin {
  target: InstallTarget;
  choice?: InstallChoice;
}

type Step =
  | { at: "address" }
  /** 정해진 대상의 계획을 만들거나, 만들어 둔 계획을 여는 중 */
  | { at: "opening"; origin: Origin | null; planId: string | null }
  | { at: "choices"; target: InstallTarget; choices: InstallChoices }
  /** origin 이 있으면 이 화면이 만든 계획이다 */
  | { at: "review"; plan: ReadyPlan; origin: Origin | null }
  | { at: "result"; plan: AppliedPlan };

export interface InstallFlowProps {
  /** 설치할 것이 이미 정해져 있다 — 열자마자 계획을 만든다 */
  target?: InstallTarget;
  /** 이미 만들어 둔 계획을 연다 */
  planId?: string;
  /** 이미 읽은 계획 — 있으면 다시 읽지 않는다 */
  plan?: InstallPlanView;
  /** 주소 칸에 미리 채울 값(자동으로 실행하지 않는다) */
  initialAddress?: string;
  /** 계획이 만들어졌거나 설치됐다 */
  onPlan?: (plan: InstallPlanView) => void;
  /** 설치가 끝났다 — 목록을 새로 읽을 때 */
  onApplied?: (plan: AppliedPlan) => void;
  /** 요청 중 — 대화상자가 닫기를 막는다 */
  onBusy?: (busy: boolean) => void;
  /** 닫기. 없으면(페이지) 주소 입력으로 돌아간다 */
  onClose?: () => void;
  /** 처음(주소 입력)으로 돌아갔다 */
  onRestart?: () => void;
}

function firstStep({ target, planId, plan }: InstallFlowProps): Step {
  if (plan) return plan.status === "applied" ? { at: "result", plan } : { at: "review", plan, origin: null };
  if (target) return { at: "opening", origin: { target }, planId: null };
  if (planId) return { at: "opening", origin: null, planId };
  return { at: "address" };
}

/** 앞 화면에서 내려 둔 스크롤을 되돌린다 — 대화상자 안이면 그 밖(뒤 화면)은 건드리지 않는다 */
function scrollToTop(el: HTMLElement | null) {
  const dialog = el?.closest('[role="dialog"]') ?? null;
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    if (p.scrollTop > 0) {
      p.scrollTop = 0;
      return;
    }
    if (p === dialog) return;
  }
}

/** 설치 — 주소 → (후보) → 확인 → 결과. 화면·대화상자·채팅 카드가 함께 쓴다 */
export function InstallFlow(props: InstallFlowProps) {
  const { onPlan, onApplied, onBusy, onClose, onRestart } = props;
  const t = useTranslations("install");
  const [step, setStep] = useState<Step>(() => firstStep(props));
  const [address, setAddress] = useState(props.initialAddress ?? "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(step.at === "opening");
  const [failure, setFailure] = useState<InstallFailure | null>(null);
  /** 닫혔거나 다른 요청으로 넘어간 뒤의 응답은 버린다 */
  const alive = useRef(false);
  const turn = useRef(0);
  const started = useRef(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // 누른 버튼이 사라지거나 꺼지면 초점이 문서로 빠진다(대화상자의 Esc·Tab 이 듣지 않는다) — 대화상자나 새 내용으로 옮긴다
    const focused = document.activeElement;
    if (focused && focused !== document.body && !focused.matches(":disabled")) return;
    (box.current?.closest<HTMLElement>('[role="dialog"]') ?? box.current)?.focus({ preventScroll: true });
  }, [step.at, busy]);

  useEffect(() => scrollToTop(box.current), [step.at]);

  const run = async <T,>(work: () => Promise<T>, done: (value: T) => void, failed?: (f: InstallFailure) => boolean) => {
    const mine = ++turn.current;
    const current = () => alive.current && mine === turn.current;
    setBusy(true);
    setFailure(null);
    try {
      const value = await work();
      if (current()) done(value);
    } catch (e) {
      const f = installFailure(e);
      if (current() && !failed?.(f)) setFailure(f);
    } finally {
      if (current()) setBusy(false);
    }
  };

  const makePlan = (origin: Origin) =>
    run(
      () => createInstallPlan(origin.target, { choice: origin.choice, accessToken: token.trim() || undefined }),
      (created) => {
        if ("choices" in created) {
          setStep({ at: "choices", target: origin.target, choices: created.choices });
          return;
        }
        setStep({ at: "review", plan: created.plan, origin });
        onPlan?.(created.plan);
      },
    );

  const openPlan = (planId: string) =>
    run(
      () => getInstallPlan(planId),
      (plan) => setStep(plan.status === "applied" ? { at: "result", plan } : { at: "review", plan, origin: null }),
    );

  const showResult = (plan: AppliedPlan) => {
    setStep({ at: "result", plan });
    onPlan?.(plan);
    onApplied?.(plan);
  };

  /** 연결 상태만 새로 읽었다 — 설치가 다시 끝난 것은 아니다 */
  const showConnections = (plan: AppliedPlan) => {
    setStep({ at: "result", plan });
    onPlan?.(plan);
  };

  const apply = (plan: ReadyPlan, body: ApplyBody) =>
    run(
      async (): Promise<AppliedPlan> => {
        onBusy?.(true);
        try {
          return await applyInstallPlan(plan.id, body);
        } catch (e) {
          // 다른 창에서 이미 설치했다 — 그 결과를 보여 준다
          if (installFailure(e).code !== "INSTALL_PLAN_APPLIED") throw e;
          const current = await getInstallPlan(plan.id);
          if (current.status !== "applied") throw e;
          return current;
        } finally {
          onBusy?.(false);
        }
      },
      showResult,
    );

  const open = ({ origin, planId }: Extract<Step, { at: "opening" }>) => {
    if (origin) void makePlan(origin);
    else if (planId) void openPlan(planId);
  };

  useEffect(() => {
    alive.current = true;
    if (!started.current) {
      started.current = true;
      if (step.at === "opening") open(step);
    }
    return () => {
      alive.current = false;
    };
    // 열릴 때 한 번 — 이후의 요청은 모두 사용자가 누른다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 처음으로 — 진행 중이던 요청의 응답은 버린다 */
  const restart = () => {
    turn.current++;
    setBusy(false);
    setFailure(null);
    setStep({ at: "address" });
    onRestart?.();
  };
  const leave = onClose ?? restart;
  const another = () => {
    setAddress("");
    setToken("");
    restart();
  };
  /** 확인하지 않고 나간다 — 이 화면이 만든 계획만 버린다 */
  const cancelPlan = (plan: ReadyPlan, origin: Origin | null) => {
    if (origin) void discardInstallPlan(plan.id);
    leave();
  };
  const replan = (plan: ReadyPlan, origin: Origin | null) => {
    const target = replanTarget(plan);
    const next = origin ?? (target ? { target } : null);
    if (next) void makePlan(next);
    else restart();
  };

  const content = () => {
    switch (step.at) {
      case "address":
        return (
          <AddressStep
            address={address}
            token={token}
            busy={busy}
            failure={failure}
            onAddress={setAddress}
            onToken={setToken}
            onSubmit={() => makePlan({ target: { address: address.trim() } })}
            onClose={onClose}
          />
        );
      case "opening":
        return failure ? (
          <div className="space-y-4">
            <FailureBox failure={failure} />
            {step.origin && (maybePrivateSource(failure) || token !== "") && <TokenField value={token} busy={busy} onChange={setToken} />}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={leave}>
                {onClose ? t("close") : t("startOver")}
              </Button>
              {(step.origin || !needsReplan(failure.code)) && (
                <RetryButton size="sm" onClick={() => open(step)}>
                  {t("retry")}
                </RetryButton>
              )}
            </div>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 py-6 text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> {step.origin ? t("planning") : t("loadingPlan")}
          </p>
        );
      case "choices":
        return (
          <ChoiceStep
            choices={step.choices}
            busy={busy}
            failure={failure}
            backLabel={props.target ? t("cancel") : t("back")}
            onPick={(choice) => makePlan({ target: step.target, choice })}
            onBack={props.target ? leave : restart}
          />
        );
      case "review":
        return (
          <PlanReview
            key={step.plan.id}
            plan={step.plan}
            busy={busy}
            failure={failure}
            cancelLabel={t("cancel")}
            onApply={(body) => apply(step.plan, body)}
            onCancel={() => cancelPlan(step.plan, step.origin)}
            onReplan={() => replan(step.plan, step.origin)}
          />
        );
      case "result":
        return (
          <InstallResult
            plan={step.plan}
            closeLabel={onClose ? t("close") : t("another")}
            onPlan={showConnections}
            onClose={onClose ?? another}
          />
        );
    }
  };

  return (
    <div ref={box} tabIndex={-1} className="outline-none">
      {content()}
    </div>
  );
}
