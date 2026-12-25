"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { useTranslations } from "next-intl";
import { BarChart3, ChevronDown, Gauge, Globe, LogOut, Settings, Terminal } from "lucide-react";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { LinkProvider } from "@astryxdesign/core/Link";
import { EXTERNAL_LINKS, isNoPrefetchHref } from "@/lib/external-links";
import { cn } from "@/lib/utils";
import { useAuthBusy } from "@/lib/use-auth-busy";
import { FOCUS_RING, ROW_HOVER, type SidebarSize } from "./styles";

const ICON = "h-4 w-4";

function Avatar({ initial }: { initial: string }) {
  return (
    <span
      aria-hidden
      className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full bg-m-pro/15 text-xs font-bold text-m-pro"
    >
      {initial}
    </span>
  );
}

/** 메뉴 항목 링크 — Next Link 그대로이되, `/api/` 주소(bench SSO 시작)는 미리 불러오지 않는다(isNoPrefetchHref). */
function MenuLink({ href, prefetch, ...rest }: ComponentProps<typeof Link>) {
  return <Link href={href} prefetch={isNoPrefetchHref(href) ? false : prefetch} {...rest} />;
}

/**
 * 사이드바 아래 계정 영역 — 아바타·이름·역할을 누르면 Astryx DropdownMenu(설정·사용량·개발자·자매 서비스·로그아웃).
 * 메뉴의 내부 주소는 Next Link 로 옮겨 화면을 다시 불러오지 않는다(흐르던 답변·입력을 지킨다).
 * 로그인하지 않았으면 로그인 화면으로 가는 링크다.
 */
export function AccountMenu({
  user,
  size,
  onLogout,
  compact = false,
}: {
  user: { name?: string; role: string } | null;
  size: SidebarSize;
  onLogout: () => void;
  /** 접힌 레일 — 아바타만 보이고 이름·역할은 단추 이름과 툴팁(title)으로 */
  compact?: boolean;
}) {
  const t = useTranslations("sidebar");
  const tBusy = useTranslations("authBusy");
  const busy = useAuthBusy();
  const tNav = useTranslations("nav");
  const rowCls = compact
    ? cn("grid h-10 w-10 shrink-0 place-items-center rounded-md transition-colors pointer-coarse:h-11 pointer-coarse:w-11", FOCUS_RING, ROW_HOVER)
    : cn(
        "flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-1.5 text-left transition-colors",
        FOCUS_RING,
        ROW_HOVER,
        size === "drawer" && "min-h-11",
      );

  if (!user) {
    // 누구인지 모르는 동안에도 로그인으로 가는 길은 둔다 — 로그인한 사람과 손님은 요청 한도를 따로 센다
    const [who, state] = busy ? [tBusy("title"), tBusy("note")] : [t("guest"), t("notLoggedIn")];
    const guestName = `${who} · ${state}`;
    return (
      <Link href="/login" className={rowCls} aria-label={compact ? guestName : undefined} title={compact ? guestName : undefined}>
        <Avatar initial={busy ? "?" : "G"} />
        {!compact && (
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-sm font-medium text-fg">{who}</span>
            <span className={cn("block text-xs text-muted", !busy && "truncate")}>{state}</span>
          </span>
        )}
      </Link>
    );
  }

  const items: DropdownMenuOption[] = [
    { id: "settings", label: tNav("items.settings"), icon: <Settings className={ICON} />, href: "/settings" },
    { id: "usage", label: tNav("items.usage"), icon: <BarChart3 className={ICON} />, href: "/usage" },
    { id: "developer", label: tNav("items.developer"), icon: <Terminal className={ICON} />, href: "/developer" },
    // 자매 서비스 — 홈페이지·bench(SSO 경로로 로그인 유지). 설정된 것만
    ...(EXTERNAL_LINKS.homepage || EXTERNAL_LINKS.bench ? [{ type: "divider" as const }] : []),
    ...(EXTERNAL_LINKS.homepage
      ? [{ id: "homepage", label: t("homepage"), icon: <Globe className={ICON} />, href: EXTERNAL_LINKS.homepage, target: "_blank" as const }]
      : []),
    ...(EXTERNAL_LINKS.bench
      ? [{ id: "bench", label: t("bench"), icon: <Gauge className={ICON} />, href: EXTERNAL_LINKS.benchSso, target: "_blank" as const }]
      : []),
    { type: "divider" },
    { id: "logout", label: t("logout"), icon: <LogOut className={ICON} />, onClick: onLogout },
  ];

  return (
    <LinkProvider component={MenuLink}>
      <DropdownMenu
        items={items}
        placement="above"
        menuWidth={232}
        renderTrigger={(props) => (
          <button
            type="button"
            {...props}
            aria-label={t("accountMenu")}
            title={compact ? `${user.name ?? t("guest")} · ${user.role}` : undefined}
            className={rowCls}
          >
            <Avatar initial={user.name?.[0] ?? "G"} />
            {!compact && (
              <>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-sm font-medium text-fg">{user.name ?? t("guest")}</span>
                  <span className="block truncate text-xs text-muted">
                    {user.role} · {t("selfHosted")}
                  </span>
                </span>
                <ChevronDown className="h-[15px] w-[15px] shrink-0 text-muted" aria-hidden />
              </>
            )}
          </button>
        )}
      />
    </LinkProvider>
  );
}
