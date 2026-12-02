"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import { matchesExtensionSearch } from "@/lib/extensions-workspace";
import type { ExtensionWorkspacePanelProps } from "../../types";
import type { CatalogSource, GalleryExtension, UserExtension } from "../types";
import { catalogGroupingEnabled } from "../catalog-groups";
import { CatalogBrowser } from "./catalog-browser";
import { InstalledExtensions } from "./installed-extensions";
import { MarketplacePublishSection } from "./marketplace-publish-section";
import { SharedExtensions } from "./shared-extensions";

export function ExtensionsSection({ view, source, query, itemId, refreshKey, onRefresh, onInstall, onSelectItem }: ExtensionWorkspacePanelProps) {
  const t = useTranslations("extensionWorkspace");
  const [extensions, setExtensions] = useState<UserExtension[]>([]);
  const [gallery, setGallery] = useState<GalleryExtension[]>([]);
  const [catalog, setCatalog] = useState<CatalogSource[]>([]);
  const [catalogGrouping, setCatalogGrouping] = useState(false);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");

  const load = useCallback(async (signal?: AbortSignal) => {
    if (view === "create") return;
    setLoadState("loading");
    try {
      if (view === "installed") {
        const result = await ApiClient.get<ApiSuccess<{ extensions: UserExtension[] }>>("/api/users/me/extensions", { signal });
        if (!signal?.aborted) setExtensions(result?.data?.extensions ?? []);
      } else {
        const result = await ApiClient.get<ApiSuccess<{ extensions: GalleryExtension[]; catalog?: CatalogSource[]; groupSources?: boolean }>>(
          "/api/users/me/extensions/gallery", { signal },
        );
        if (signal?.aborted) return;
        setGallery(result?.data?.extensions ?? []);
        setCatalog(result?.data?.catalog ?? []);
        setCatalogGrouping(catalogGroupingEnabled(result?.data));
      }
      if (!signal?.aborted) setLoadState("ready");
    } catch {
      if (!signal?.aborted) setLoadState("error");
    }
  }, [view]);

  useEffect(() => {
    const request = new AbortController();
    void load(request.signal);
    return () => request.abort();
  }, [load, refreshKey]);

  if (view === "create") return <MarketplacePublishSection onPublishedAction={onRefresh} />;

  return (
    <Card>
      <CardHeader><CardTitle>{t(view === "installed" ? "plugin" : "pluginCatalog")}</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {loadState === "error" ? (
          <p role="alert" className="text-sm text-danger">
            {t("loadFailed")}{" "}
            <button type="button" className="underline" onClick={() => void load()}>{t("retry")}</button>
          </p>
        ) : view === "installed" ? (
          <InstalledExtensions
            extensions={extensions}
            loading={loadState === "loading"}
            query={query}
            selectedId={itemId}
            refreshKey={refreshKey}
            onSelect={onSelectItem}
            onExtensions={setExtensions}
            onInstall={onInstall}
          />
        ) : loadState === "loading" ? (
          <p role="status" className="text-sm text-muted">{t("loading")}</p>
        ) : (
          <>
            {source !== "curated" && (
              <SharedExtensions gallery={gallery.filter((entry) => matchesExtensionSearch(query, entry.name, entry.description, entry.source_url))} onInstall={onInstall} />
            )}
            {source !== "shared" && (
              <CatalogBrowser
                catalog={catalog}
                grouping={catalogGrouping}
                onCatalog={setCatalog}
                onReload={() => void load()}
                onInstall={onInstall}
                query={query}
              />
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
