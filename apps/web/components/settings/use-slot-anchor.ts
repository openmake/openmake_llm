"use client";

import { useEffect } from "react";
import { slotAnchorId, slotControlId } from "./model-assignments-constants";

/** 위쪽 카드가 늦게 읽혀 자리가 밀리는 동안 따라가는 시간(ms) */
const FOLLOW_MS = 3_000;
/** 사용자가 스스로 움직이면 그만 따라간다 */
const USER_MOVES = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * 다른 화면이 `#slot-…` 로 이끈 슬롯을 보이게 한다. 슬롯은 읽은 뒤에 그려져 브라우저의 # 이동이 닿지 않으므로,
 * 처음 그려졌을 때(`drawn`) 옮기고 화면의 높이가 자리 잡을 때까지 잠깐 따라간다. 초점도 모델을 고르는 칸으로 옮긴다 —
 * 눈으로만 옮기면 키보드와 화면 낭독기는 쪽의 처음에 남는다.
 */
export function useSlotAnchor(drawn: boolean): void {
  useEffect(() => {
    const prefix = `#${slotAnchorId("")}`;
    if (!drawn || !window.location.hash.startsWith(prefix)) return;
    const target = document.getElementById(window.location.hash.slice(1));
    if (!target) return;
    const go = () => target.scrollIntoView?.({ block: "center" });
    go();
    // 읽는 동안 다른 칸에 적기 시작했으면 빼앗지 않는다
    if (!document.activeElement?.matches("input, textarea, select")) {
      document.getElementById(slotControlId(window.location.hash.slice(prefix.length)))?.focus({ preventScroll: true });
    }
    if (!window.ResizeObserver) return;
    const layout = new window.ResizeObserver(go);
    for (let el = target.parentElement; el; el = el.parentElement) layout.observe(el);
    const stop = () => {
      layout.disconnect();
      clearTimeout(timer);
      for (const type of USER_MOVES) window.removeEventListener(type, stop);
    };
    const timer = setTimeout(stop, FOLLOW_MS);
    for (const type of USER_MOVES) window.addEventListener(type, stop, { passive: true });
    return stop;
  }, [drawn]);
}
