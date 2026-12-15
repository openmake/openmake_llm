"use client";

/**
 * @module lib/mobile-shell
 * @description 좁은 화면(lg 아래) 셸 규칙 — 하단 탭바를 그리는 화면.
 * 채팅(`/`)은 탭바를 그리지 않는다: 머리줄 ☰ 가 같은 메뉴 드로어를 열고, 입력창이 화면 아래 끝(safe-area 포함)을 직접 쓴다(시안 v2 L19 · MB1 · MB2).
 * 탭바(components/mobile-sidebar)와 그 자리만큼 비우는 <main> 아래 여백(components/workspace-main)이 이 한 규칙을 같이 본다.
 */
import { useSyncExternalStore } from "react";

/** 이 화면에 하단 탭바가 있는가 */
export function hasMobileTabBar(pathname: string): boolean {
  return pathname !== "/";
}

/** 좁은 셸의 경계 — Tailwind lg(64rem) 아래. 탭바 · 드로어 · 채팅 머리줄 ☰ 가 쓰는 `lg:hidden` 과 같은 선이다 */
const NARROW_SHELL_QUERY = "(max-width: 63.99rem)";

function subscribeNarrowShell(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mq = window.matchMedia(NARROW_SHELL_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
const narrowShellSnapshot = () => typeof window.matchMedia === "function" && window.matchMedia(NARROW_SHELL_QUERY).matches;

/** 지금 좁은 셸(lg 아래)인가 — CSS 로 가를 수 없는 것(메뉴 항목처럼 데이터로 만드는 것)에만 쓴다. 서버 그림은 넓은 쪽 */
export function useNarrowShell(): boolean {
  return useSyncExternalStore(subscribeNarrowShell, narrowShellSnapshot, () => false);
}
