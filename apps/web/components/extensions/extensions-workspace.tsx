"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useEnabledWebAddons } from "@/addons/registry";
import { InstallDialog } from "@/components/install/install-dialog";
import { PageBody } from "@/components/ui/primitives";
import {
  extensionWorkspacePath,
  type ExtensionSource,
  type ExtensionType,
  type ExtensionView,
} from "@/lib/extensions-workspace";
import type { InstallTarget } from "@/lib/install-plan";
import { loginHref } from "@/lib/login-return";
import { useAppStore } from "@/lib/store";

const VIEWS: readonly ExtensionView[] = ["installed", "discover", "create"];
const TYPES: readonly ExtensionType[] = ["plugin", "skill", "mcp"];
const CREATION_TYPES: readonly ExtensionType[] = ["skill", "plugin", "mcp"];
/** 거르개의 "전체" 값 — 유형·출처 값과 겹치지 않는다 */
const ALL = "all";

export function ExtensionsWorkspace({
  view,
  type,
  source,
  item,
  edit,
}: {
  view: ExtensionView;
  type?: ExtensionType;
  source?: ExtensionSource;
  item?: string;
  edit?: boolean;
}) {
  const t = useTranslations("extensionWorkspace");
  const installText = useTranslations("extensions");
  const router = useRouter();
  const user = useAppStore((state) => state.auth.currentUser);
  const authResolved = useAppStore((state) => state.authResolved);
  const addons = useEnabledWebAddons();
  const [search, setSearch] = useState("");
  const [install, setInstall] = useState<{ target?: InstallTarget } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((value) => value + 1);

  const order = view === "create" ? CREATION_TYPES : TYPES;
  const panels = addons.flatMap((addon) => addon.extensionWorkspace ? [addon.extensionWorkspace] : [])
    .sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  const currentPanels = panels.filter((panel) => panel.views.includes(view));
  const sources: readonly ExtensionSource[] = [
    ...(currentPanels.some((panel) => panel.type === "plugin") ? ["shared", "curated"] as const : []),
    ...(currentPanels.some((panel) => panel.type === "mcp") ? ["templates"] as const : []),
  ];
  const visiblePanels = currentPanels.filter((panel) => {
    if (view === "installed") return !type || type === panel.type;
    if (view === "discover" && source) return panel.type === (source === "templates" ? "mcp" : "plugin");
    return true;
  });

  return (
    <>
      <PageBody>
        {/* 머리 — 스크롤 영역 안에서 함께 움직인다(시안 .x-ph1) */}
        <HStack gap={3} vAlign="end" wrap="wrap" className="mb-5">
          <VStack gap={1} className="min-w-0 flex-1">
            <Heading level={1} className="font-display text-[26px] leading-tight tracking-[-0.03em]">{t("title")}</Heading>
            <Text color="secondary" size="sm">{t("description")}</Text>
          </VStack>
          {user && <Button variant="primary" label={installText("installButton")} onClick={() => setInstall({})} />}
        </HStack>
        {!authResolved ? <p role="status" className="text-sm text-muted">{t("loading")}</p> : !user ? (
          <Link className="text-sm text-accent underline" href={loginHref(extensionWorkspacePath({ view, type, source, item, edit }))}>
            {t("signIn")}
          </Link>
        ) : (
          <VStack gap={5}>
            <nav aria-label={t("title")}>
              <TabList value={view} onChange={() => {}} hasDivider>
                {VIEWS.map((tab) => <Tab key={tab} value={tab} label={t(tab)} as={Link} href={extensionWorkspacePath({ view: tab })} />)}
              </TabList>
            </nav>
            {view !== "create" && currentPanels.length > 0 && (
              <HStack gap={3} wrap="wrap" vAlign="center">
                <TextInput
                  type="search"
                  label={t("search")}
                  isLabelHidden
                  placeholder={t("search")}
                  value={search}
                  onChange={setSearch}
                  hasClear
                  containerClassName="w-full sm:w-72"
                />
                <Selector
                  label={t(view === "installed" ? "type" : "source")}
                  isLabelHidden
                  size="md"
                  width={200}
                  value={(view === "installed" ? type : source) ?? ALL}
                  options={[
                    { value: ALL, label: `${t(view === "installed" ? "type" : "source")}: ${t("all")}` },
                    ...(view === "installed"
                      ? currentPanels.map((panel) => ({ value: panel.type, label: t(panel.type) }))
                      : sources.map((candidate) => ({ value: candidate, label: t(candidate) }))),
                  ]}
                  onChange={(value) => {
                    const filter = view === "installed" ? { type: currentPanels.find((panel) => panel.type === value)?.type } :
                      { source: sources.find((candidate) => candidate === value) };
                    router.push(extensionWorkspacePath({ view, ...filter }), { scroll: false });
                  }}
                />
                {item && (
                  <Link href={extensionWorkspacePath({ view, type, source })} className="text-sm text-accent underline">{t("showAllItems")}</Link>
                )}
              </HStack>
            )}
            {visiblePanels.length ? visiblePanels.map(({ type: panelType, Component }) => (
              <Component
                key={`${user.id}:${view}:${panelType}`}
                view={view}
                source={source}
                query={search}
                itemId={type === panelType || (!type && panelType === (source === "templates" ? "mcp" : "plugin")) ? item : undefined}
                edit={type === panelType && edit}
                refreshKey={refreshKey}
                onRefresh={refresh}
                onInstall={(target) => setInstall({ target })}
                onSelectItem={(id) => {
                  const path = extensionWorkspacePath({ type, item: id });
                  if (id) router.push(path, { scroll: false });
                  else router.replace(path, { scroll: false });
                }}
              />
            )) : <p role="status" className="text-sm text-muted">{t("unavailable")}</p>}
          </VStack>
        )}
      </PageBody>
      <InstallDialog open={install !== null} target={install?.target} onClose={() => setInstall(null)} onApplied={refresh} />
    </>
  );
}
