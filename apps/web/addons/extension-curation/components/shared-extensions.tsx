"use client";

import { useTranslations } from "next-intl";
import { Download, Share2 } from "lucide-react";
import { Button } from "@/components/ui/primitives";
import { installedLabels, type InstallTarget } from "@/lib/install-plan";
import type { GalleryExtension } from "../types";
import { DeploymentModeBadge } from "./extension-deployment-badge";

/** 공유된 확장의 계획은 갤러리 라우트가 만든다 — 공유 판정(보이는 것 = 설치할 수 있는 것)이 거기 있다 */
const galleryTarget = (extensionId: string): InstallTarget => ({
  endpoint: `/api/users/me/extensions/gallery/${encodeURIComponent(extensionId)}/plan`,
});

function SharedRow({ item, onInstall }: { item: GalleryExtension; onInstall: (target: InstallTarget) => void }) {
  const t = useTranslations("extensions.gallery");
  const { version, revision } = installedLabels(item);
  return (
    <li className="flex items-center gap-3 rounded-lg border border-border p-3.5">
      <Share2 className="h-4 w-4 shrink-0 text-accent" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-fg">
          {item.name}
          {version && <span className="ml-1.5 font-mono text-xs text-muted">v{version}</span>}
          {item.owned && <span className="ml-1.5 text-xs text-muted">{t("owned")}</span>}
        </p>
        {item.deployment_mode && item.deployment_mode !== "default_off" && (
          <div className="mt-1"><DeploymentModeBadge mode={item.deployment_mode} /></div>
        )}
        <p className="mt-0.5 truncate text-xs text-muted">
          {item.description || item.source_url}
          {revision && <span className="ml-1.5 font-mono">@{revision}</span>}
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={() => onInstall(galleryTarget(item.id))}>
        <Download className="h-4 w-4" />
        {t("install")}
      </Button>
    </li>
  );
}

/** 워크스페이스 갤러리 — 다른 사용자가 공유한 확장. 설치는 내 계정으로 원본을 다시 읽는다 */
export function SharedExtensions({ gallery, onInstall }: { gallery: GalleryExtension[]; onInstall: (target: InstallTarget) => void }) {
  const t = useTranslations("extensions.gallery");
  return (
    <div className="border-t border-border pt-4">
      <p className="mb-1 text-sm font-medium text-fg">{t("title")}</p>
      <p className="mb-3 text-xs text-muted">{t("description")}</p>
      {gallery.length === 0 ? (
        <p className="text-xs text-muted">{t("empty")}</p>
      ) : (
        <ul className="space-y-2">
          {gallery.map((g) => <SharedRow key={g.id} item={g} onInstall={onInstall} />)}
        </ul>
      )}
    </div>
  );
}
