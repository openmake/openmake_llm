"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CLIENT_TIMING } from "@/lib/config";

/**
 * `active` 인 동안 `read` 를 되풀이한다(연결 중인 MCP 서버의 상태). 정한 횟수를 넘으면 멈추고(`stalled`) 사용자가 다시 확인한다(`resume`).
 * 한 번 못 읽은 것은 다음 차례에 다시 읽는다. `active` 가 바뀌면 처음부터 센다.
 * `read` 는 화면을 떠났거나 멈춘 뒤에 온 결과를 버리도록 `live` 를 받는다.
 */
export function usePollWhile(active: boolean, read: (live: () => boolean) => Promise<unknown>): { stalled: boolean; resume: () => void } {
  const [tries, setTries] = useState(0);
  const [counted, setCounted] = useState(active);
  if (counted !== active) {
    setCounted(active);
    setTries(0);
  }
  const stalled = active && tries >= CLIENT_TIMING.INSTALL_POLL_LIMIT;
  // 부모가 다시 그려져도(답변이 흘러나오는 동안) 기다리던 시간이 처음부터 다시 시작되지 않게 한다
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  }, [read]);

  useEffect(() => {
    if (!active || tries >= CLIENT_TIMING.INSTALL_POLL_LIMIT) return;
    let live = true;
    const timer = setTimeout(() => {
      const next = () => live && setTries((n) => n + 1);
      latest.current(() => live).then(next, next);
    }, CLIENT_TIMING.INSTALL_POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, tries]);

  const resume = useCallback(() => setTries(0), []);
  return { stalled, resume };
}
