"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { Button, Card, CardHeader, CardTitle, CardContent } from "@/components/ui/primitives";
import { InstallDialog } from "@/components/install/install-dialog";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import type { InstallTarget } from "@/lib/install-plan";
import { catalogGroupingEnabled } from "../catalog-groups";
import type { CatalogSource, GalleryExtension, UserExtension } from "../types";
import { CatalogBrowser } from "./catalog-browser";
import { InstalledExtensions } from "./installed-extensions";
import { MarketplacePublishSection } from "./marketplace-publish-section";
import { SharedExtensions } from "./shared-extensions";

/**
 * 확장 번들 관리 — 설치된 것, 워크스페이스에서 공유된 것, 등록된 카탈로그. 설치와 업데이트는 어디서 시작하든
 * 같은 설치 대화상자(내용 확인 → 설치)를 쓴다.
 */
export function ExtensionsSection() {
  const t = useTranslations("extensions");
  const [extensions, setExtensions] = useState<UserExtension[]>([]);
  const [loading, setLoading] = useState(true);
  const [gallery, setGallery] = useState<GalleryExtension[]>([]);
  const [catalog, setCatalog] = useState<CatalogSource[]>([]);
  // 다중 플러그인 원본 묶음(opt-in) — 갤러리 응답에 groupSources 가 있을 때만. 없으면 종전처럼 평면 목록
  const [catalogGrouping, setCatalogGrouping] = useState(false);
  /** 열린 설치 대화상자 — target 이 없으면 주소를 묻는다 */
  const [install, setInstall] = useState<{ target?: InstallTarget } | null>(null);
  /** 설치·업데이트가 끝날 때마다 오른다 — 펼친 상세·업데이트 확인 결과를 새로 시작한다 */
  const [installs, setInstalls] = useState(0);

  const load = useCallback(async () => {
    try {
      const res = await ApiClient.get<ApiSuccess<{ extensions: UserExtension[] }>>("/api/users/me/extensions");
      setExtensions(res?.data?.extensions ?? []);
    } catch {
      /* 비로그인/실패 — 빈 목록 유지 */
    } finally {
      setLoading(false);
    }
  }, []);

  const loadGallery = useCallback(async () => {
    try {
      const res = await ApiClient.get<ApiSuccess<{ extensions: GalleryExtension[]; catalog?: CatalogSource[]; groupSources?: boolean }>>(
        "/api/users/me/extensions/gallery",
      );
      setGallery(res?.data?.extensions ?? []);
      setCatalog(res?.data?.catalog ?? []);
      setCatalogGrouping(catalogGroupingEnabled(res?.data));
    } catch {
      /* 실패 — 빈 갤러리 유지 */
    }
  }, []);

  useEffect(() => {
    void load();
    void loadGallery();
  }, [load, loadGallery]);

  const openInstall = (target: InstallTarget) => setInstall({ target });

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{t("title")}</CardTitle>
          <Button size="sm" onClick={() => setInstall({})}>
            <Plus className="h-4 w-4" aria-hidden="true" /> {t("installButton")}
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted">{t("description")}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <InstalledExtensions
          key={installs}
          extensions={extensions}
          loading={loading}
          onExtensions={setExtensions}
          onShared={() => void loadGallery()}
          onInstall={openInstall}
        />
        <SharedExtensions gallery={gallery} onInstall={openInstall} />
        <CatalogBrowser
          catalog={catalog}
          grouping={catalogGrouping}
          onCatalog={setCatalog}
          onReload={() => void loadGallery()}
          onInstall={openInstall}
        />
      </CardContent>
      <MarketplacePublishSection onPublishedAction={() => { void load(); void loadGallery(); }} />
      <InstallDialog
        open={install !== null}
        target={install?.target}
        onClose={() => setInstall(null)}
        onApplied={() => {
          setInstalls((n) => n + 1);
          void load();
        }}
      />
    </Card>
  );
}
