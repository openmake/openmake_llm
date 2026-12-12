"use client";

import { useState, useEffect } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { MessageSquare, Sparkles, Menu, X, LogIn, Package } from "lucide-react";
import { useTranslations } from "next-intl";
import { Sidebar } from "./sidebar";
import { useAppStore } from "@/lib/store";
import { NAV_ROLE_RANK, type NavRole } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { useFocusTrap } from "@/components/ui/primitives";
import { EXTENSIONS_PATH } from "@/lib/extensions-workspace";

/** 모바일: 하단 탭바(44px+ 터치 타깃) + "메뉴" 탭으로 전체 드로어. 데스크탑(lg)은 고정 사이드바. */
const TABS: { labelKey: string; href: string; icon: typeof MessageSquare; minRole: NavRole }[] = [
  { labelKey: "chat", href: "/", icon: MessageSquare, minRole: "guest" },
  { labelKey: "agent", href: "/agent-tasks", icon: Sparkles, minRole: "user" },
  { labelKey: "extensions", href: EXTENSIONS_PATH, icon: Package, minRole: "user" },
];

export function MobileSidebar() {
  const t = useTranslations("mobileNav");
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const chatEpoch = useAppStore((s) => s.chatEpoch);
  const user = useAppStore((s) => s.auth.currentUser);
  // 드로어의 검색 행은 명령 팔레트를 연다 — 팔레트가 열리는 바로 그 그림에서 드로어를 내려야
  // 드로어의 포커스 되돌리기가 팔레트 검색칸의 포커스를 빼앗지 않는다(effect 로 닫으면 한 박자 늦다)
  const paletteOpen = useAppStore((s) => s.commandPaletteOpen);
  const drawerOpen = open && !paletteOpen;
  const roleRank = NAV_ROLE_RANK[user?.role ?? "guest"];
  const tabs = TABS.filter((tab) => roleRank >= NAV_ROLE_RANK[tab.minRole]);

  // 채팅 화면에서 새 대화를 열면 URL 이 그대로여도 드로어를 닫는다.
  // 지난 대화를 열 때는 셋 다 바뀌지 않으므로(이미 `/` 면 주소도 그대로) 사이드바가 열림(opened)을 알려 닫는다.
  useEffect(() => setOpen(false), [pathname, chatEpoch, paletteOpen]);
  // 드로어 focus trap·Escape 닫기(F19.8)
  const drawerRef = useFocusTrap<HTMLDivElement>(drawerOpen, () => setOpen(false));

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <>
      {/* 전체 메뉴 드로어 ("메뉴" 탭으로 열림) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-black/40"
            onClick={() => setOpen(false)}
          />
          {/* 시안 v2 04 모바일 — 드로어는 316px(좁은 화면에서는 배경이 48px 보이게), 행은 44px */}
          <div ref={drawerRef} role="dialog" aria-modal="true" aria-label={t("openMenu")} tabIndex={-1} className="absolute left-0 top-0 h-full w-[min(316px,calc(100vw-48px))] shadow-3 outline-none">
            <Sidebar size="drawer" onConversationOpened={() => setOpen(false)} />
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t("closeMenu")}
              className="absolute right-1 top-1 grid h-11 w-11 place-items-center rounded-md text-muted hover:bg-surface-3 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            >
              <X className="h-[18px] w-[18px]" />
            </button>
          </div>
        </div>
      )}

      {/* 하단 탭바 (모바일 전용) */}
      {/* data-toast-clearance — 토스트는 탭바 위로 띄운다(components/toast-host.tsx) */}
      <nav data-toast-clearance className="fixed inset-x-0 bottom-0 z-30 flex items-stretch border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
        {tabs.map((tab) => (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={isActive(tab.href) ? "page" : undefined}
            className={cn(
              "flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition",
              isActive(tab.href) ? "text-accent" : "text-muted hover:text-fg",
            )}
          >
            <tab.icon className="h-5 w-5" />
            {t(tab.labelKey)}
          </Link>
        ))}
        {!user && (
          <Link
            href="/login"
            className="flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-muted transition hover:text-fg"
          >
            <LogIn className="h-5 w-5" />
            {t("login")}
          </Link>
        )}
        <button
          onClick={() => setOpen(true)}
          aria-label={t("openMenu")}
          className="flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-muted transition hover:text-fg"
        >
          <Menu className="h-5 w-5" />
          {t("menu")}
        </button>
      </nav>
    </>
  );
}
