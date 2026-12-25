"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { useTranslations } from "next-intl";
import { PageTabs } from "@/components/ui/page-tabs";
import { useInPageFrame } from "@/components/ui/page-frame";
import { cn } from "@/lib/utils";
import { useEnabledWebAddons } from "@/addons/registry";
import type { AdminNavigationSection, HubId } from "@/addons/types";
import { useRsiEvents } from "@/lib/rsi-events";
import { useAppStore } from "@/lib/store";

type RouteLink = { href: string; label: string };

/** Base 탭 뒤·사이에 켜진 add-on 의 탭을 순서 값으로 끼운다 */
function useHubTabs(hub: HubId, base: readonly RouteLink[]): RouteLink[] {
  const t = useTranslations();
  const addons = useEnabledWebAddons();
  const ordered = [
    ...base.map((tab, i) => ({ ...tab, order: (i + 1) * 10 })),
    ...addons.flatMap((a) => a.hubTabs ?? []).filter((x) => x.hub === hub).map((x) => ({ href: x.href, label: t(x.labelKey), order: x.order })),
  ];
  return ordered.sort((a, b) => a.order - b.order).map(({ href, label }) => ({ href, label }));
}

/** 히스토리 허브 — 대화 기록 (+ add-on 탭: 딥 리서치) */
export function HistoryTabs() {
  const t = useTranslations("pageTabs");
  const tabs = useHubTabs("history", [{ href: "/history", label: t("history") }]);
  return <PageTabs tabs={tabs} />;
}

/** 개발자 허브 — 문서 | API 액세스 (기존 nav.items 라벨 재사용 — 중복 키 방지) */
export function DeveloperTabs() {
  const t = useTranslations("pageTabs");
  const tNav = useTranslations("nav");
  const tabs = useHubTabs("developer", [
    { href: "/developer", label: t("docs") },
    { href: "/api-access", label: tNav("items.apiAccess") },
    { href: "/desktop-app", label: t("desktopApp") },
  ]);
  return <PageTabs tabs={tabs} />;
}

const RSI_PATH = "/admin/rsi";

const ADMIN_NAVIGATION = [
  { id: "overview", pages: [{ href: "/admin", labelKey: "pageTabs.dashboard" }] },
  { id: "usage", pages: [
    { href: "/admin/analytics", labelKey: "nav.items.analytics" },
    { href: "/admin/conversations", labelKey: "nav.items.conversationsAdmin" },
  ] },
  { id: "health", pages: [
    { href: "/admin/metrics", labelKey: "nav.items.metrics" },
    { href: "/admin/slo", labelKey: "nav.items.sloAdmin" },
    { href: "/admin/alerts", labelKey: "nav.items.alerts" },
  ] },
  { id: "ai", pages: [
    { href: "/admin/model-roles", labelKey: "nav.items.modelRolesAdmin" },
    { href: "/admin/evaluations", labelKey: "nav.items.evaluationsAdmin" },
    { href: "/admin/extensions", labelKey: "nav.items.extensionsAdmin" },
    { href: RSI_PATH, labelKey: "nav.items.rsiAdmin" },
  ] },
  { id: "tasks", pages: [
    { href: "/admin/agent-task-metrics", labelKey: "nav.items.agentTaskMetricsAdmin" },
    { href: "/admin/schedules", labelKey: "nav.items.schedulesAdmin" },
  ] },
  { id: "accounts", pages: [
    { href: "/admin/organizations", labelKey: "nav.items.organizationsAdmin" },
    { href: "/admin/users", labelKey: "nav.items.usersAdmin" },
    { href: "/admin/quota-requests", labelKey: "nav.items.quotaRequestsAdmin" },
    { href: "/admin/cost-rates", labelKey: "nav.items.costRatesAdmin" },
  ] },
  { id: "system", pages: [
    { href: "/admin/system-settings", labelKey: "nav.items.systemSettingsAdmin" },
    { href: "/admin/addons", labelKey: "nav.items.addonsAdmin" },
    { href: "/admin/audit", labelKey: "nav.items.auditLog" },
    { href: "/admin/bridge-devices", labelKey: "nav.items.bridgeDevicesAdmin" },
  ] },
] as const satisfies readonly {
  id: AdminNavigationSection;
  pages: readonly { href: string; labelKey: string }[];
}[];

export function AdminTabs() {
  const t = useTranslations();
  const navigation = useTranslations("adminNavigation");
  const pathname = usePathname();
  const role = useAppStore((s) => s.auth.currentUser?.role);
  const addons = useEnabledWebAddons();
  const framed = useInPageFrame();
  const unread = useRsiEvents().data?.unread ?? 0;
  if (role !== "admin") return null;

  /** 자기 개선에서 확인하지 않은 일의 수 — 관리자 첫 화면에서 그 탭까지 따라갈 수 있게 묶음의 이름에도 적는다 */
  const withUnread = (label: string) => (unread > 0 ? t("sidebarRail.withCount", { label, count: unread }) : label);
  const contributions = addons.flatMap((addon) => addon.hubTabs ?? []).filter((tab) => tab.hub === "admin");
  const sections = ADMIN_NAVIGATION.map(({ id, pages }) => {
    const tabs = [
      ...pages.map((tab, i) => ({ ...tab, order: (i + 1) * 10 })),
      ...contributions.filter((tab) => tab.adminSection === id),
    ];
    return {
      id,
      label: tabs.some(({ href }) => href === RSI_PATH) ? withUnread(navigation(`groups.${id}`)) : navigation(`groups.${id}`),
      tabs: tabs
        .sort((a, b) => a.order - b.order)
        .map(({ href, labelKey }) => ({ href, label: href === RSI_PATH ? withUnread(t(labelKey)) : t(labelKey) })),
    };
  });
  const active = sections.find(({ tabs }) => tabs.some((tab) => tab.href === pathname));
  const hasPageTabs = Boolean(active && active.tabs.length > 1);

  return (
    <>
      {/* 쪽 틀(PageFrame) 안이면 틀의 안쪽 폭을 따르고, 아래 본문과 18 띄운다(시안 .x-tabs margin-bottom) — 둘째 줄 탭이 있으면 그 줄이 띄운다 */}
      <nav aria-label={navigation("label")} className={cn("min-w-0", framed ? !hasPageTabs && "mb-[18px]" : "px-4 sm:px-6")}>
        {/* 좁은 폭도 같은 가로 탭(시안 v2 관리자 모바일 .x-tabs) — 넘치는 탭은 TabList 가 가로로 스크롤하고 선택한 탭을 보이는 자리로 옮긴다.
            터치(pointer-coarse)는 탭 높이 44 — 마우스 폭에서는 시안 높이 그대로 */}
        <TabList value={active?.id ?? ""} onChange={() => {}} hasDivider overflow="scroll">
          {sections.map(({ id, label, tabs }) => (
            <Tab key={id} value={id} label={label} as={Link} href={tabs[0].href} className="pointer-coarse:min-h-11" />
          ))}
        </TabList>
      </nav>
      {active && hasPageTabs && (
        <PageTabs tabs={active.tabs} label={active.label} />
      )}
    </>
  );
}
