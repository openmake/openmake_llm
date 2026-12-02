"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { VStack } from "@astryxdesign/core/VStack";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useEnabledWebAddons } from "@/addons/registry";
import { InstallDialog } from "@/components/install/install-dialog";
import { PageBody, PageHeader } from "@/components/ui/primitives";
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
      <PageHeader
        title={t("title")}
        actions={user && (
          <HStack gap={2} wrap="wrap" hAlign="end">
            <Link href="/approvals" className="text-sm text-fg-2 underline-offset-4 hover:underline">
              {t("approvals")}
            </Link>
            <Button variant="primary" label={installText("installButton")} onClick={() => setInstall({})} />
          </HStack>
        )}
      />
      <PageBody>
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
                <label className="flex items-center gap-2 text-sm text-fg-2">
                  {t(view === "installed" ? "type" : "source")}
                  <select
                    className="rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg"
                    value={view === "installed" ? type ?? "" : source ?? ""}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      const filter = view === "installed" ? { type: currentPanels.find((panel) => panel.type === value)?.type } :
                        { source: sources.find((candidate) => candidate === value) };
                      router.push(extensionWorkspacePath({ view, ...filter }), { scroll: false });
                    }}
                  >
                    <option value="">{t("all")}</option>
                    {view === "installed"
                      ? currentPanels.map((panel) => <option key={panel.type} value={panel.type}>{t(panel.type)}</option>)
                      : sources.map((candidate) => <option key={candidate} value={candidate}>{t(candidate)}</option>)}
                  </select>
                </label>
                {item && view === "installed" && (
                  <Link href={extensionWorkspacePath({ type })} className="text-sm text-accent underline">{t("showAllItems")}</Link>
                )}
              </HStack>
            )}
            {visiblePanels.length ? visiblePanels.map(({ type: panelType, Component }) => (
              <Component
                key={`${user.id}:${view}:${panelType}`}
                view={view}
                source={source}
                query={search}
                itemId={type === panelType || (!type && panelType === "plugin") ? item : undefined}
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
