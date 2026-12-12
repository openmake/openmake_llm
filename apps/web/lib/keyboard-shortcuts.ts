/**
 * 워크스페이스 단축키 — 시안 v2 의 ⌘K(명령 팔레트) · ⌘⇧O(새 대화) · ⌘\(사이드바 접기).
 * Mac 은 ⌘, 그 밖은 Ctrl 이다. Mac 의 Ctrl+K 는 입력칸의 "줄 끝까지 지우기"라 가로채지 않는다.
 */
import { useSyncExternalStore } from "react";

export type ShortcutId = "commandPalette" | "newChat" | "toggleSidebar";

interface Shortcut {
  /** KeyboardEvent.key(소문자) */
  key: string;
  /** 물리 키 — 한글 입력 상태처럼 key 가 라틴 글자가 아닐 때만 본다(배열이 다른 자판에서 엉뚱한 키가 걸리지 않게) */
  code: string;
  shift: boolean;
}

export const SHORTCUTS: Record<ShortcutId, Shortcut> = {
  commandPalette: { key: "k", code: "KeyK", shift: false },
  newChat: { key: "o", code: "KeyO", shift: true },
  toggleSidebar: { key: "\\", code: "Backslash", shift: false },
};

/** 출력되는 ASCII 한 글자 — 이때는 key 로 판정하고, 아니면(한글·조합 키) code 로 판정한다 */
const PRINTABLE_ASCII = /^[\x21-\x7e]$/;

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return /mac|iphone|ipad|ipod/i.test(nav.userAgentData?.platform || nav.platform || nav.userAgent || "");
}

type ShortcutEvent = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** 그 키 입력이 어느 단축키인지 — 아니면 null */
export function matchShortcut(e: ShortcutEvent, mac: boolean): ShortcutId | null {
  if (e.altKey) return null;
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod) return null;
  const key = e.key.toLowerCase();
  for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) {
    const sc = SHORTCUTS[id];
    if (e.shiftKey !== sc.shift) continue;
    if (key === sc.key || (!PRINTABLE_ASCII.test(e.key) && e.code === sc.code)) return id;
  }
  return null;
}

/** 수식 키 표기 — "⌘" / "Ctrl+" */
export function modKeyLabel(mac: boolean): string {
  return mac ? "⌘" : "Ctrl+";
}

/** 단축키를 이루는 글쇠 — 키캡을 글쇠마다 하나씩 그릴 때(시안 v2 `kbd`). ["⌘","⇧","O"] / ["Ctrl","Shift","O"] */
export function shortcutKeys(id: ShortcutId, mac: boolean): string[] {
  const sc = SHORTCUTS[id];
  const key = sc.key.toUpperCase();
  return mac ? ["⌘", ...(sc.shift ? ["⇧"] : []), key] : ["Ctrl", ...(sc.shift ? ["Shift"] : []), key];
}

/** 화면에 보이는 단축키 — "⌘K"·"⌘⇧O" / "Ctrl+K"·"Ctrl+Shift+O" */
export function shortcutLabel(id: ShortcutId, mac: boolean): string {
  return shortcutKeys(id, mac).join(mac ? "" : "+");
}

/** aria-keyshortcuts 값 — "Meta+K" / "Control+Shift+O" */
export function shortcutAria(id: ShortcutId, mac: boolean): string {
  const sc = SHORTCUTS[id];
  return [mac ? "Meta" : "Control", ...(sc.shift ? ["Shift"] : []), sc.key.toUpperCase()].join("+");
}

const noSubscribe = () => () => {};

/** 이 기기가 Mac 인지 — 서버 그림과 첫 수화는 Ctrl 표기로 맞추고, 그 뒤 실제 기기로 바꾼다 */
export function useIsMac(): boolean {
  return useSyncExternalStore(noSubscribe, isMacPlatform, () => false);
}

/**
 * 수화가 끝났는지 — 서버 그림과 첫 수화에서는 false.
 * localStorage 에서 바로 읽힌 값(접힌 사이드바 등)을 첫 그림에 쓰면 서버 HTML 과 어긋나므로 이것으로 한 번 늦춘다.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(noSubscribe, () => true, () => false);
}

/** 한글 등 조합 중인 키 입력 — Enter·Escape·화살표를 입력기에 맡긴다(keyCode 229 는 조합 시작 직후의 Safari·Chrome) */
export function isComposingKey(e: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
  return e.isComposing || e.keyCode === 229;
}
