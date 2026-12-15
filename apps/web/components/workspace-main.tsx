"use client";

import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { hasMobileTabBar } from "@/lib/mobile-shell";

/**
 * 워크스페이스 본문 열(<main>) — 좁은 화면에서 하단 탭바(3.25rem + safe-area)가 있는 화면만 그만큼 아래를 비운다.
 * 탭바가 없는 채팅은 비우지 않고 입력창이 safe-area 를 직접 잡는다(lib/mobile-shell). lg 이상은 탭바가 없어 늘 0.
 * 레이아웃 계약(h-dvh · overflow-hidden — 각 화면이 스크롤 컨테이너를 만든다)은 (workspace)/layout.tsx 주석 그대로다.
 * data-workspace-main — 토스트가 이 열의 가운데 아래에 선다(components/toast-host.tsx, 시안 v2 .x-toast)
 */
export function WorkspaceMain({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <main
      data-workspace-main
      className={cn(
        "flex min-w-0 flex-1 flex-col overflow-hidden lg:pb-0",
        hasMobileTabBar(pathname) && "pb-[calc(3.25rem+env(safe-area-inset-bottom))]",
      )}
    >
      {children}
    </main>
  );
}
