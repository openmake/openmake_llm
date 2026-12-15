"use client";

/**
 * 좁은 화면(lg 아래) 채팅 머리줄의 양 끝 단추 — 시안 v2 모바일 .x-top: ☰ · 제목 ▾ · ✎(44×44, 머리줄 좌우 6).
 * 채팅은 하단 탭바가 없으므로(lib/mobile-shell) ☰ 가 그 "메뉴" 탭과 같은 드로어를 연다. lg 이상에서는 그리지 않는다(사이드바가 늘 있다).
 */
import Link from "next/link";
import { Menu, SquarePen } from "lucide-react";
import { useTranslations } from "next-intl";
import { useAppStore } from "@/lib/store";

const ICON_BUTTON =
  "grid h-11 w-11 shrink-0 place-items-center rounded-[var(--radius-element)] text-fg-2 transition-colors hover:bg-[var(--color-overlay-hover)] hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent lg:hidden";

/** ☰ — 메뉴 드로어를 연다(store.mobileDrawerOpen). 드로어를 닫으면 포커스가 이 단추로 돌아온다(드로어의 useFocusTrap) */
export function MobileMenuButton() {
  const t = useTranslations("mobileNav");
  const setOpen = useAppStore((s) => s.setMobileDrawerOpen);
  return (
    <button type="button" onClick={() => setOpen(true)} aria-label={t("openMenu")} aria-haspopup="dialog" className={ICON_BUTTON}>
      <Menu className="h-5 w-5" aria-hidden />
    </button>
  );
}

/** ✎ — 새 대화. 사이드바의 "새 대화" 행과 같은 동작(주소를 `/` 로 두고 대화를 비운다) */
export function MobileNewChatButton() {
  const t = useTranslations("sidebar");
  const clearChat = useAppStore((s) => s.clearChat);
  return (
    <Link href="/" onClick={() => clearChat()} aria-label={t("newChat")} title={t("newChat")} className={ICON_BUTTON}>
      <SquarePen className="h-[19px] w-[19px]" aria-hidden />
    </Link>
  );
}
