"use client";

import { useTranslations } from "next-intl";
import { Download, Share2 } from "lucide-react";
import { Button } from "@astryxdesign/core/Button";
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
    // 좁은 폭(sm 미만)에서는 설치 단추를 본문 아래 줄로 내린다(아이콘 | 본문 격자, 단추는 본문 열) — 한 줄에 두면
    // 390px 에서 이름 칸이 버전·단추에 밀려 11px 까지 줄었다. 이름 줄은 줄바꿈되고 이름·설명은 두 줄까지. sm 이상은 종전 그대로
    <li className="flex items-start gap-3.5 px-4 py-4 max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)] max-sm:gap-y-3">
      <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-[11px] bg-surface-2 text-fg-2 shadow-[inset_0_0_0_1px_var(--border)]">
        <Share2 className="h-[18px] w-[18px]" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-2 text-[14.5px] font-semibold text-fg max-sm:flex-wrap max-sm:gap-y-0.5">
          <span className="max-sm:line-clamp-2 max-sm:break-words sm:truncate">{item.name}</span>
          {version && <span className="shrink-0 font-mono text-[13px] font-normal text-muted">v{version}</span>}
          {item.owned && <span className="shrink-0 text-xs font-normal text-muted">{t("owned")}</span>}
        </p>
        <p className="mt-0.5 text-[13px] text-muted max-sm:line-clamp-2 sm:truncate">
          {item.description || item.source_url}
          {revision && <span className="ml-1.5 font-mono">@{revision}</span>}
        </p>
        {item.deployment_mode && item.deployment_mode !== "default_off" && (
          <div className="mt-2 flex flex-wrap gap-1.5"><DeploymentModeBadge mode={item.deployment_mode} /></div>
        )}
      </div>
      <Button
        variant="secondary"
        size="sm"
        icon={<Download className="h-4 w-4" />}
        label={t("install")}
        className="max-sm:col-start-2 max-sm:justify-self-start"
        onClick={() => onInstall(galleryTarget(item.id))}
      />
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
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {gallery.map((g) => <SharedRow key={g.id} item={g} onInstall={onInstall} />)}
        </ul>
      )}
    </div>
  );
}
