"use client";

import { useAppStore } from "./store";

/**
 * 누가 보고 있는지 정해졌는가 — 로그인 사용자를 알거나, 로그인 확인(`/api/auth/me`)이 끝나 손님으로 판정됐다.
 *
 * 사용자별로 담아 두는 목록은 이 값이 참일 때 읽는다. 화면을 새로 열면 확인이 끝나기 전까지 손님으로 보여,
 * 먼저 읽으면 손님 이름으로 한 번 · 내 이름으로 또 한 번 같은 목록을 받는다(`/api/chat` 은 1분 한도를 전송과 함께 쓴다).
 *
 * 답이 오래 오지 않으면 손님으로 보고 참이 된다(`authWaitOver`). 권한이나 로그인 권유의 판정에는 쓰지 않는다 — `authResolved` 를 본다.
 */
export function useViewerKnown(): boolean {
  return useAppStore((s) => s.authResolved || s.authWaitOver || !!s.auth.currentUser);
}
