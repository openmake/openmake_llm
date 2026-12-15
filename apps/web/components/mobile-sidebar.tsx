"use client";

import { useEffect, type MouseEvent as ReactMouseEvent } from "react";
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
import { hasMobileTabBar } from "@/lib/mobile-shell";

/**
 * 모바일: 하단 탭바(44px+ 터치 타깃) + "메뉴" 탭으로 전체 드로어. 데스크탑(lg)은 고정 사이드바.
 * 채팅(`/`)은 탭바를 그리지 않고 머리줄 ☰ 가 같은 드로어를 연다(lib/mobile-shell) — 열림은 store.mobileDrawerOpen 하나라
 * 닫힘 규칙 · 포커스 가두기 · 닫은 뒤 연 단추로 포커스 되돌리기(useFocusTrap)가 어느 단추로 열든 같다.
 */
const TABS: { labelKey: string; href: string; icon: typeof MessageSquare; minRole: NavRole }[] = [
  { labelKey: "chat", href: "/", icon: MessageSquare, minRole: "guest" },
  { labelKey: "agent", href: "/agent-tasks", icon: Sparkles, minRole: "user" },
  { labelKey: "extensions", href: EXTENSIONS_PATH, icon: Package, minRole: "user" },
];

/**
 * 드로어 안에서 이 탭으로 옮기는 링크를 눌렀는가 — 그러면 드로어를 닫는다.
 * 지금 화면과 같은 곳을 가리키는 링크(`/agent-tasks` 에서 "에이전트 작업", `/` 에서 로고, 계정 메뉴의 지금 설정 화면 등)는
 * 주소가 그대로라 아래 effect 로는 닫히지 않는다. 다른 화면으로 가는 링크도 여기서 먼저 닫힌다(주소가 바뀌면 effect 도 닫는다).
 * 이동이 아닌 것은 닫지 않는다:
 *  - 새 탭·새 창으로 여는 클릭(⌘/Ctrl/Shift/Alt, 가운데 단추 — 가운데 단추는 click 이 아니라 auxclick 이라 애초에 오지 않는다)
 *  - `target` 이 있는 링크(`_blank` — 자매 서비스), 내려받기 링크, 다른 출처(외부) 링크
 *  - 링크가 아닌 단추 — 계정 메뉴·대화 ⋯ 메뉴를 여는 단추, 폴더·프로젝트 접기, 검색(팔레트는 effect 가 닫는다)
 * 계정 메뉴는 Astryx 가 popover(top layer)로 띄우지만 DOM·React 트리 모두 드로어 안이라, 메뉴 안 링크도 같은 길로 닫힌다.
 */
function isSameTabLinkClick(e: ReactMouseEvent<HTMLElement>): boolean {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
  if (!link) return false;
  if (link.target && link.target !== "_self") return false;
  if (link.hasAttribute("download")) return false;
  return link.origin === window.location.origin;
}

/**
 * 하단 탭 한 칸. 키보드 포커스 표시는 칸 안쪽에 그린다(안쪽 2px 띄운 2px 외곽선) — 탭바가 화면 왼쪽 · 오른쪽 · 아래 끝에 닿아,
 * 전역 바깥 링(2 + 2, globals.css)은 양 끝 칸("채팅" · "메뉴")에서 화면 밖으로 잘렸다(드로어를 닫고 "메뉴" 로 포커스가 돌아올 때 보인다).
 */
const TAB_ITEM =
  "flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-[11px] font-medium transition focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-accent";

export function MobileSidebar() {
  const t = useTranslations("mobileNav");
  const open = useAppStore((s) => s.mobileDrawerOpen);
  const setOpen = useAppStore((s) => s.setMobileDrawerOpen);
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
  useEffect(() => setOpen(false), [pathname, chatEpoch, paletteOpen, setOpen]);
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
          {/* 링크 클릭은 캡처 단계에서 고른다 — Astryx 레이어(계정 메뉴 popover)는 React 버블을 레이어 뿌리에서 멈춘다
              (layerClickBoundary). 닫기는 이 클릭의 처리가 다 끝난 다음 작업으로 미룬다: 브라우저는 사용자 클릭의 리스너
              사이마다 microtask 를 돌리므로, 여기서 바로 닫으면 버블 단계 전에 드로어가 내려가 링크가 DOM 에서 빠지고
              Next Link 가 클릭을 받지 못해 문서를 통째로 다시 불러온다(흐르던 답변·입력이 사라진다). */}
          <div
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label={t("openMenu")}
            tabIndex={-1}
            onClickCapture={(e) => { if (isSameTabLinkClick(e)) setTimeout(() => setOpen(false), 0); }}
            className="absolute left-0 top-0 h-full w-[min(316px,calc(100vw-48px))] shadow-3 outline-none"
          >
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

      {/* 하단 탭바 (모바일 전용, 채팅 화면 제외 — 채팅은 머리줄 ☰) */}
      {/* data-toast-clearance — 토스트는 탭바 위로 띄운다(components/toast-host.tsx) */}
      {hasMobileTabBar(pathname) && (
        <nav data-toast-clearance className="fixed inset-x-0 bottom-0 z-30 flex items-stretch border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
          {tabs.map((tab) => (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={isActive(tab.href) ? "page" : undefined}
              className={cn(
                TAB_ITEM,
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
              className={cn(TAB_ITEM, "text-muted hover:text-fg")}
            >
              <LogIn className="h-5 w-5" />
              {t("login")}
            </Link>
          )}
          <button
            onClick={() => setOpen(true)}
            aria-label={t("openMenu")}
            className={cn(TAB_ITEM, "text-muted hover:text-fg")}
          >
            <Menu className="h-5 w-5" />
            {t("menu")}
          </button>
        </nav>
      )}
    </>
  );
}
