/**
 * @module lib/task-step-name
 * @description 에이전트 작업 단계의 이름. 서버는 종류를 코드(`tool_result`, `final_turn`)로만 주고, 화면은 여기서 사람이 읽을 말로 바꾼다.
 *
 * `deliver_first`·`final_turn` 은 코드 에이전트와 같은 말이다(openmake_code 의 `tasks.step.*`). 나중에 생길 종류는 서버의 글을 그대로 보인다.
 * 서버가 저장하는 종류가 여기 다 있는지는 apps/api 의 `__tests__/web/task-step-names.test.ts` 가 본다.
 */
import { useCallback } from "react";
import { useTranslations } from "next-intl";

export const NAMED_TASK_STEPS = [
  "plan",
  "assistant",
  "assistant_tool_call",
  "tool_result",
  "artifact",
  "diff",
  "steering",
  "plan_edit",
  "retry",
  "thinking_downgrade",
  "context_trim",
  "output_repetition",
  "model_switch",
  "model_fallback",
  "sandbox_wait",
  "sandbox_unavailable",
  "hitl_degrade",
  "rsi_guidance",
  "deliver_first",
  "final_turn",
  "test_verify",
  "spreadsheet_verify",
  "judge",
  "judge_shadow",
  "verify_skipped",
] as const;

/** 병렬 에이전트의 활동 — 작업의 단계와 따로 저장되는 종류다(서버의 `SubagentStepType`). `handoff` 는 화면에 오지 않는다 */
export const NAMED_SUBAGENT_STEPS = ["queued", "started", "awaiting", "parked", "resumed", "tool_call", "tool_result", "final", "error"] as const;

/** 종류의 이름. 모르는 종류는 서버의 글 그대로이고, 종류가 없으면 "단계" 다 */
export function useTaskStepName(): (type: string | undefined) => string {
  const t = useTranslations("agentTasks");
  return useCallback((type: string | undefined) => {
    const named = NAMED_TASK_STEPS.find((name) => name === type);
    return named ? t(`stepNames.${named}`) : type || t("stepUnnamed");
  }, [t]);
}

export function useSubagentStepName(): (type: string) => string {
  const t = useTranslations("agentTasks.subagentSteps");
  return useCallback((type: string) => {
    const named = NAMED_SUBAGENT_STEPS.find((name) => name === type);
    return named ? t(named) : type;
  }, [t]);
}
