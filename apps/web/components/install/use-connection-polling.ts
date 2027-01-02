"use client";

import { getInstallPlan } from "@/lib/install-api";
import { anyConnecting, type AppliedPlan } from "@/lib/install-plan";
import { usePollWhile } from "@/lib/use-poll-while";

/** 연결 중인 서버가 있는 동안 설치 계획의 상태를 다시 읽는다. */
export function useConnectionPolling(
  plan: AppliedPlan,
  onPlan: (plan: AppliedPlan) => void,
): { stalled: boolean; resume: () => void } {
  return usePollWhile(anyConnecting(plan.connections), async (live) => {
    const next = await getInstallPlan(plan.id);
    if (live() && next.status === "applied") onPlan(next);
  });
}
