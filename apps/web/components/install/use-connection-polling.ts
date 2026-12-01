"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CLIENT_TIMING } from "@/lib/config";
import { getInstallPlan } from "@/lib/install-api";
import { anyConnecting, type AppliedPlan } from "@/lib/install-plan";

/**
 * 연결 중인 서버가 있는 동안 상태를 다시 읽는다. 정한 횟수를 넘으면 멈추고(`stalled`) 사용자가 다시 확인한다(`resume`).
 */
export function useConnectionPolling(
  plan: AppliedPlan,
  onPlan: (plan: AppliedPlan) => void,
): { stalled: boolean; resume: () => void } {
  const [tries, setTries] = useState(0);
  const connecting = anyConnecting(plan.connections);
  const stalled = connecting && tries >= CLIENT_TIMING.INSTALL_POLL_LIMIT;
  // 부모가 다시 그려져도(답변이 흘러나오는 동안) 기다리던 시간이 처음부터 다시 시작되지 않게 한다
  const latest = useRef(onPlan);
  useEffect(() => {
    latest.current = onPlan;
  }, [onPlan]);

  useEffect(() => {
    if (!connecting || tries >= CLIENT_TIMING.INSTALL_POLL_LIMIT) return;
    let live = true;
    const timer = setTimeout(() => {
      getInstallPlan(plan.id).then(
        (next) => {
          if (!live) return;
          if (next.status === "applied") latest.current(next);
          setTries((n) => n + 1);
        },
        // 한 번 못 읽은 것은 다음 차례에 다시 읽는다
        () => live && setTries((n) => n + 1),
      );
    }, CLIENT_TIMING.INSTALL_POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [connecting, tries, plan.id]);

  const resume = useCallback(() => setTries(0), []);
  return { stalled, resume };
}
