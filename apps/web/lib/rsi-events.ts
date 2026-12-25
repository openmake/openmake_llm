"use client";

/**
 * 자기 개선에서 확인하지 않은 일 — 사이드바의 수와 `/admin/rsi` 맨 위 띠가 같은 것을 읽는다. 관리자가 아니면 묻지 않는다.
 * 어디까지 확인했는지는 계정마다 이 브라우저에 둔다 — 다른 기기에서는 따로 확인한다. 저장소를 쓸 수 없으면 최근 것이 늘 보인다.
 */
import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { RSI_EVENTS_POLL_MS } from "@/lib/constants/sidebar";
import { RsiAdminApi, rsiKeys, type RsiEvents } from "@/lib/rsi-admin";
import { useAppStore } from "@/lib/store";

const CHANGED = "omk:rsi-events-seen";
const keyOf = (userId: string) => `omk_rsi_events_seen:${userId}`;

function readSeen(userId: string): string | null {
  try { return window.localStorage.getItem(keyOf(userId)); } catch { return null; }
}

/** 다른 탭에서 확인한 것도 따라간다 */
function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => { window.removeEventListener("storage", onChange); window.removeEventListener(CHANGED, onChange); };
}

export function useRsiEvents(): { data: RsiEvents | null; confirm: () => void } {
  const user = useAppStore((s) => s.auth.currentUser);
  const admin = user?.role === "admin" ? String(user.id) : null;
  const seen = useSyncExternalStore(subscribe, () => (admin ? readSeen(admin) : null), () => null);
  const { data } = useQuery({
    queryKey: rsiKeys.events(seen), queryFn: () => RsiAdminApi.events(seen), enabled: admin !== null, staleTime: 0, refetchInterval: RSI_EVENTS_POLL_MS,
  });
  const through = data?.seen_through;
  return {
    data: (admin && data) || null,
    confirm: () => {
      if (!admin || !through) return;
      try { window.localStorage.setItem(keyOf(admin), through); } catch { /* 저장하지 못하면 띠가 그대로 남는다 */ }
      window.dispatchEvent(new window.Event(CHANGED));
    },
  };
}
