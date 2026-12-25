"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft, Plus, Search } from "lucide-react";
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { Selector } from "@astryxdesign/core/Selector";
import { VStack } from "@astryxdesign/core/VStack";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useEnabledWebAddons } from "@/addons/registry";
import { InstallDialog } from "@/components/install/install-dialog";
import { CreateEntry } from "@/components/extensions/create-entry";
import { PageFrame, PageHeader } from "@/components/ui/primitives";
import {
  extensionWorkspacePath,
  type ExtensionSource,
  type ExtensionType,
  type ExtensionView,
} from "@/lib/extensions-workspace";
import type { InstallTarget } from "@/lib/install-plan";
import { loginHref } from "@/lib/login-return";
import { useAppStore } from "@/lib/store";
import { useAuthBusy } from "@/lib/use-auth-busy";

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
  const busy = useAuthBusy();
  const tBusy = useTranslations("authBusy");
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
    // 만들기 — 카드에서 고른 유형의 폼만(시안 v2 카드 입구, X8). 유형을 고르지 않았으면 카드 입구가 대신 선다
    if (view === "create") return type === panel.type;
    return true;
  });
  const createEntry = view === "create" && visiblePanels.length === 0;

  return (
    <>
      {/* 쪽 틀(시안 v2 .x-page — 확장은 안쪽 최대 1040). 머리는 스크롤 영역 안에서 함께 움직인다(.x-ph1) */}
      <PageFrame width="catalog">
        <PageHeader
          title={t("title")}
          description={t("description")}
          actions={user && (
            // 시안 v2 확장 .x-ph1 .r — "+ 주소로 설치"
            <Button variant="primary" label={installText("installButton")} icon={<Plus className="h-4 w-4" aria-hidden="true" />} onClick={() => setInstall({})} />
          )}
        />
        {!authResolved ? <p role="status" className="text-sm text-muted">{t("loading")}</p> : busy ? <p role="status" className="text-sm text-muted">{tBusy("note")}</p> : !user ? (
          <Link className="text-sm text-accent underline" href={loginHref(extensionWorkspacePath({ view, type, source, item, edit }))}>
            {t("signIn")}
          </Link>
        ) : (
          <VStack gap={5}>
            {/* 시안 v2 .x-tabs — 칸 높이를 Astryx 가장 큰 크기(36, 시안 40)로, 글자 굵기는 고른 칸도 500(색만 바뀐다).
                굵기는 Astryx 탭이 쓰는 변수를 이 줄 안에서만 바꾼다 */}
            <nav aria-label={t("title")} data-extension-tabs="" className="[--font-weight-normal:500] [--font-weight-semibold:500]">
              <TabList value={view} onChange={() => {}} hasDivider size="lg">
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
                  // 시안 v2 확장 검색(.x-input — 돋보기 · 높이 36 · 폭 320)
                  startIcon={<Search className="h-4 w-4" aria-hidden="true" />}
                  size="lg"
                  containerClassName="w-full sm:w-80"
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
            {view === "create" && visiblePanels.length > 0 && (
              <Link href={extensionWorkspacePath({ view: "create" })} className="inline-flex w-fit items-center gap-1 text-sm text-fg-2 hover:text-fg" data-create-back="">
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                {t("createEntry.back")}
              </Link>
            )}
            {createEntry ? (
              <CreateEntry types={currentPanels.map((panel) => panel.type)} onImport={() => setInstall({})} />
            ) : visiblePanels.length ? visiblePanels.map(({ type: panelType, Component }) => (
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
      </PageFrame>
      <InstallDialog open={install !== null} target={install?.target} onClose={() => setInstall(null)} onApplied={refresh} />
    </>
  );
}
