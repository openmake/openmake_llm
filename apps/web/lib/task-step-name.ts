/**
 * @module lib/task-step-name
 * @description 에이전트 작업 단계의 이름. 한도에 가까워져 일의 방향이 바뀐 단계는 종류 글(`final_turn`)만으로는 왜 갑자기 끝내는지 알 수 없다.
 *
 * 말은 코드 에이전트와 같다(openmake_code 의 `tasks.step.*`). 그 밖의 종류와 나중에 생길 종류는 서버의 글을 그대로 보인다.
 */
import { useCallback } from "react";
import { useTranslations } from "next-intl";

const NAMED = ["deliver_first", "final_turn"] as const;

export function useTaskStepName(): (type: string) => string {
  const t = useTranslations("agentTasks.stepNames");
  return useCallback((type: string) => {
    const named = NAMED.find((name) => name === type);
    return named ? t(named) : type;
  }, [t]);
}
