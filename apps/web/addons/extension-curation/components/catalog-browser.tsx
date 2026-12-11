"use client";

import { useState, type Dispatch, type SetStateAction } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight, Download, Loader2, Plus, RefreshCw, Store, Trash2 } from "lucide-react";
import { Button, Input } from "@/components/ui/primitives";
import { GalleryItemBadges } from "@/components/settings/gallery-item-badges";
import { ApiClient } from "@/lib/api-client";
import type { InstallTarget } from "@/lib/install-plan";
import { useAppStore } from "@/lib/store";
import { catalogGroups, isGroupedCatalogView } from "../catalog-groups";
import type { CatalogSource } from "../types";
import { CatalogSourceAdmin } from "./catalog-source-admin";
import { confirmDialog } from "@/lib/confirm-dialog";

/** 카탈로그 페이지 크기 — 대형 마켓플레이스(수백 개) 스크롤 방지 */
const CATALOG_PAGE_SIZE = 20;
/** category 미보유 플러그인의 필터 버킷 키 */
const UNCATEGORIZED = "__none__";
const CATALOG_SELECT_CLS =
  "min-w-0 h-8 flex-1 rounded-md border border-border-strong bg-surface px-2.5 text-xs text-fg outline-none transition focus:border-accent sm:max-w-[240px]";

/** 관리자가 등록한 확장 원본의 플러그인 목록 — 설치는 내 계정으로 원본을 다시 읽는다 */
export function CatalogBrowser({
  catalog,
  onCatalog,
  onReload,
  onInstall,
  query,
}: {
  catalog: CatalogSource[];
  onCatalog: Dispatch<SetStateAction<CatalogSource[]>>;
  /** 원본을 등록·동기화했다 — 목록을 새로 읽는다 */
  onReload: () => void;
  onInstall: (target: InstallTarget) => void;
  query: string;
}) {
  const t = useTranslations("extensions");
  const locale = useLocale();
  const [catalogUrl, setCatalogUrl] = useState("");
  const [catalogBusy, setCatalogBusy] = useState<string | null>(null);
  // 카탈로그 단일 브라우저 — 소스/카테고리 셀렉트 + 키워드 검색 + 페이지 (16개 소스 스택 대신 한 리스트)
  const [catalogSource, setCatalogSource] = useState("");
  /** 동기화 후 관리 패널(상태 표시) 재조회 신호 */
  const [catalogAdminTick, setCatalogAdminTick] = useState(0);
  const [catalogCategory, setCatalogCategory] = useState("");
  const [catalogPage, setCatalogPage] = useState(0);
  const [lastQuery, setLastQuery] = useState(query);
  if (lastQuery !== query) {
    setLastQuery(query);
    setCatalogPage(0);
  }
  const isAdmin = useAppStore((s) => s.auth.currentUser?.role === "admin");

  // 파생값: 설치 가능 항목 평면화 → 소스 필터 → 카테고리 필터 → 페이지
  const catalogEntries = catalog.flatMap((src) =>
    src.plugins
      .filter((p) => p.installable !== false)
      .map((p) => ({ plugin: p, srcId: src.id, srcName: src.name, multiPlugin: src.plugins.length > 1 })),
  );
  const sourceScoped = catalogSource ? catalogEntries.filter((e) => e.srcId === catalogSource) : catalogEntries;
  const catalogCategoryCounts = new Map<string, number>();
  for (const e of sourceScoped) {
    const c = e.plugin.category ?? UNCATEGORIZED;
    catalogCategoryCounts.set(c, (catalogCategoryCounts.get(c) ?? 0) + 1);
  }
  const catalogCategories = [...catalogCategoryCounts.keys()].sort();
  const categoryScoped = catalogCategory
    ? sourceScoped.filter((e) => (e.plugin.category ?? UNCATEGORIZED) === catalogCategory)
    : sourceScoped;
  const searchQuery = query.trim().toLowerCase();
  // 묶음 화면 — 플러그인 여럿인 원본은 카드 한 줄로, 평면 목록에서는 뺀다(카드를 누르면 원본 선택으로 들어간다)
  const groupedView = isGroupedCatalogView(catalogSource || catalogCategory, searchQuery);
  const groupCards = groupedView ? catalogGroups(catalog) : [];
  const groupedIds = new Set(groupCards.map((g) => g.id));
  const catalogFilteredAll = searchQuery
    ? categoryScoped.filter((e) =>
        [e.plugin.name, e.plugin.description, e.plugin.description_ko, e.plugin.category, e.srcName]
          .some((v) => v?.toLowerCase().includes(searchQuery)),
      )
    : categoryScoped;
  const catalogFiltered = groupedIds.size > 0 ? catalogFilteredAll.filter((e) => !groupedIds.has(e.srcId)) : catalogFilteredAll;
  const catalogTotalPages = Math.max(1, Math.ceil(catalogFiltered.length / CATALOG_PAGE_SIZE));
  const catalogPageClamped = Math.min(catalogPage, catalogTotalPages - 1);
  const catalogPageEntries = catalogFiltered.slice(
    catalogPageClamped * CATALOG_PAGE_SIZE,
    (catalogPageClamped + 1) * CATALOG_PAGE_SIZE,
  );
  const selectedSource = catalogSource ? catalog.find((s) => s.id === catalogSource) : undefined;

  async function registerCatalogSource() {
    const url = catalogUrl.trim();
    if (!url || catalogBusy) return;
    setCatalogBusy("register");
    try {
      await ApiClient.post("/api/users/me/extensions/catalog", { url });
      setCatalogUrl("");
      onReload();
    } catch {
      /* 실패 — 입력 유지, 재시도 가능 */
    } finally {
      setCatalogBusy(null);
    }
  }

  async function syncCatalogSource(id: string) {
    if (catalogBusy) return;
    setCatalogBusy(id);
    try {
      await ApiClient.post(`/api/users/me/extensions/catalog/${id}/sync`, {});
      onReload();
    } catch {
      /* 실패 — 사유는 관리 패널의 동기화 상태로 보인다 */
    } finally {
      setCatalogBusy(null);
      setCatalogAdminTick((n) => n + 1);
    }
  }

  async function removeCatalogSource(id: string) {
    if (!(await confirmDialog({ message: t("catalog.removeConfirm"), confirmLabel: t("catalog.removeAria"), tone: "danger" }))) return;
    try {
      await ApiClient.del(`/api/users/me/extensions/catalog/${id}`);
      onCatalog((list) => list.filter((s) => s.id !== id));
    } catch {
      /* 실패 */
    }
  }

  return (
    <div className="border-t border-border pt-4">
      <p className="mb-1 flex items-center gap-1.5 text-sm font-medium text-fg">
        <Store className="h-4 w-4 text-accent" /> {t("catalog.title")}
      </p>
      <p className="mb-3 text-xs text-muted">{t("catalog.description")}</p>

      {isAdmin && (
        <div className="mb-3 flex items-center gap-2">
          <Input
            value={catalogUrl}
            onChange={(e) => setCatalogUrl(e.target.value)}
            placeholder={t("catalog.urlPlaceholder")}
            className="min-w-0 flex-1"
          />
          <Button
            size="sm"
            disabled={catalogBusy === "register" || !catalogUrl.trim()}
            onClick={() => void registerCatalogSource()}
          >
            {catalogBusy === "register" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {t("catalog.register")}
          </Button>
        </div>
      )}

      {catalog.length === 0 ? (
        <p className="text-xs text-muted">{t("catalog.empty")}</p>
      ) : (
        <div className="rounded-lg border border-border">
          {/* 소스·카테고리 셀렉트 — 16개 소스 스택 대신 한 화면 단일 리스트 */}
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3.5 py-2.5">
            <select
              value={catalogSource}
              aria-label={t("catalog.sourceAria")}
              onChange={(e) => {
                setCatalogSource(e.target.value);
                setCatalogCategory("");
                setCatalogPage(0);
              }}
              className={CATALOG_SELECT_CLS}
            >
              <option value="">{t("catalog.sourceAll", { count: catalogEntries.length })}</option>
              {catalog.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.plugins.filter((p) => p.installable !== false).length})
                </option>
              ))}
            </select>
            {catalogCategories.length > 1 && (
              <select
                value={catalogCategory}
                aria-label={t("catalog.categoryAria")}
                onChange={(e) => {
                  setCatalogCategory(e.target.value);
                  setCatalogPage(0);
                }}
                className={CATALOG_SELECT_CLS}
              >
                <option value="">{t("catalog.categoryAll", { count: sourceScoped.length })}</option>
                {catalogCategories.map((c) => (
                  <option key={c} value={c}>
                    {c === UNCATEGORIZED ? t("catalog.uncategorized") : c} ({catalogCategoryCounts.get(c)})
                  </option>
                ))}
              </select>
            )}
            {isAdmin && selectedSource && (
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("catalog.syncAria")}
                  disabled={catalogBusy === selectedSource.id}
                  onClick={() => void syncCatalogSource(selectedSource.id)}
                >
                  {catalogBusy === selectedSource.id ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("catalog.removeAria")}
                  onClick={() => void removeCatalogSource(selectedSource.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </>
            )}
          </div>
          {selectedSource && (
            <p className="truncate border-b border-border px-3.5 py-1.5 font-mono text-xs text-muted">
              {selectedSource.url}
              <span className="ml-1.5 font-sans">
                {t("catalog.installableCount", {
                  count: sourceScoped.length,
                  total: selectedSource.plugins.length,
                })}
              </span>
            </p>
          )}
          {isAdmin && selectedSource && (
            <CatalogSourceAdmin sourceId={selectedSource.id} refreshKey={catalogAdminTick} />
          )}
          {groupCards.length > 0 && (
            <ul className="divide-y divide-border border-b border-border">
              {groupCards.map((g) => (
                // 좁은 폭(sm 미만)에서는 단추를 아래 줄로 내리고 이름은 두 줄까지 — 단추와 한 줄이면 이름이 말줄임으로 잘렸다
                <li key={`group:${g.id}`} className="flex items-center gap-3 px-3.5 py-2.5 max-sm:flex-wrap max-sm:gap-y-2">
                  <div className="min-w-0 flex-1 max-sm:basis-full">
                    <p className="text-sm text-fg max-sm:line-clamp-2 max-sm:break-words sm:truncate">{g.name}</p>
                    <p className="mt-0.5 text-xs text-muted">
                      {t("catalog.groupSummary", { count: g.installable })}
                      {g.mcp > 0 && <span className="ml-1.5">{t("catalog.groupMcp", { count: g.mcp })}</span>}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setCatalogSource(g.id);
                      setCatalogCategory("");
                      setCatalogPage(0);
                    }}
                  >
                    {t("catalog.groupOpen")}
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {catalogFiltered.length === 0 && groupCards.length > 0 ? null : catalogFiltered.length === 0 ? (
            <p className="px-3.5 py-2.5 text-xs text-muted">{t("catalog.noneInstallable")}</p>
          ) : (
            <ul className="divide-y divide-border">
              {catalogPageEntries.map((e) => {
                const p = e.plugin;
                return (
                  // 좁은 폭(sm 미만)에서는 설치 단추를 아래 줄로 내리고, 이름은 두 줄까지 · 버전·배지는 그 아래로 흐른다.
                  // sm 이상은 종전 한 줄 말줄임 그대로(이름 span 은 넓은 폭에서 스타일이 없는 인라인이라 모습이 같다)
                  <li key={`${e.srcId}:${p.name}`} className="flex items-center gap-3 px-3.5 py-2.5 max-sm:flex-wrap max-sm:gap-y-2">
                    <div className="min-w-0 flex-1 max-sm:basis-full">
                      <p className="text-sm text-fg sm:truncate">
                        <span className="max-sm:line-clamp-2 max-sm:break-words">{p.name}</span>
                        {p.version && <span className="ml-1.5 font-mono text-xs text-muted max-sm:ml-0">v{p.version}</span>}
                        <GalleryItemBadges catalogId={e.srcId} pluginName={p.name} />
                        {p.hasMcp && (
                          <span className="ml-1.5 rounded border border-border px-1.5 py-0.5 font-mono text-xs text-muted">MCP</span>
                        )}
                        {!catalogSource && (
                          <span className="ml-1.5 rounded bg-surface px-1.5 py-0.5 text-xs text-muted">
                            {e.srcName}
                          </span>
                        )}
                      </p>
                      {(p.description || p.description_ko) && (
                        <p
                          className="mt-0.5 line-clamp-2 text-xs text-muted"
                          title={locale === "ko" && p.description_ko ? p.description : undefined}
                        >
                          {locale === "ko" && p.description_ko ? p.description_ko : p.description}
                        </p>
                      )}
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onInstall({ catalogId: e.srcId, ...(e.multiPlugin ? { plugin: p.name } : {}) })}
                    >
                      <Download className="h-4 w-4" />
                      {t("gallery.install")}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          {catalogTotalPages > 1 && (
            <div className="flex items-center justify-center gap-1 border-t border-border px-3.5 py-1.5">
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("catalog.prevPageAria")}
                disabled={catalogPageClamped === 0}
                onClick={() => setCatalogPage(catalogPageClamped - 1)}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-xs tabular-nums text-muted">
                {t("catalog.pageInfo", { page: catalogPageClamped + 1, total: catalogTotalPages })}
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("catalog.nextPageAria")}
                disabled={catalogPageClamped >= catalogTotalPages - 1}
                onClick={() => setCatalogPage(catalogPageClamped + 1)}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
