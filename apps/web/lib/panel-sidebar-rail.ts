"use client";

/**
 * 출처 · 아티팩트 패널을 열면 데스크톱 사이드바를 레일(60)로 접는다 — 대화 열을 넓힌다(시안 v2, AR1 · 전체 화면 AR12).
 *  - 패널을 닫으면(또는 채팅 화면을 떠나면) 패널이 접은 사이드바를 다시 편다.
 *  - 패널이 열린 동안 사용자가 사이드바를 다시 펴면 그 선택을 기억해 다음 패널부터 접지 않는다(store.toggleSidebarCollapsed).
 *  - 좁은 화면(lg 아래)은 사이드바가 드로어라 건드리지 않는다 — 영속된 데스크톱 접힘 값을 바꾸지 않게.
 * 전체 화면은 패널 안의 보기라 같은 규칙을 따른다(패널이 열려 있으면 이미 레일이다).
 */
import { useEffect } from "react";
import { selectSidePanelOpen, useAppStore } from "@/lib/store";

/** 아티팩트 패널의 넓은 화면 기준과 같다(artifact-panel WIDE_QUERY) */
const WIDE_QUERY = "(min-width: 64rem)";

function isWide(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(WIDE_QUERY).matches;
}

/** 패널이 접은 사이드바를 되돌린다 — 사용자가 그새 직접 접고 폈으면(railed 가 풀렸으면) 그대로 둔다 */
function restoreSidebar(): void {
  const s = useAppStore.getState();
  if (!s.sidebarRailedByPanel) return;
  useAppStore.setState({ sidebarCollapsed: false, sidebarRailedByPanel: false });
}

export function usePanelSidebarRail(): void {
  const panelOpen = useAppStore(selectSidePanelOpen);

  useEffect(() => {
    if (!panelOpen) {
      restoreSidebar();
      return;
    }
    if (!isWide()) return;
    const s = useAppStore.getState();
    if (!s.sidebarCollapsed && !s.sidebarKeptWithPanel) useAppStore.setState({ sidebarCollapsed: true, sidebarRailedByPanel: true });
  }, [panelOpen]);

  // 채팅 화면을 떠나면 되돌린다 — 다른 화면에서 레일로 남지 않게(돌아와 패널이 그대로 열려 있으면 다시 접는다)
  useEffect(() => restoreSidebar, []);
}

/** 채팅 화면에 놓는 자리 — 그리는 것은 없다 */
export function PanelSidebarRail(): null {
  usePanelSidebarRail();
  return null;
}
