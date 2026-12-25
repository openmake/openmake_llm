"use client";

import { useTranslations } from "next-intl";
import { ExternalLink } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { CLI_LATEST_RELEASE_URL } from "@/lib/constants/external-links";

/** 터미널 CLI 받기 — 서버가 게시하지 않으므로 릴리스 쪽으로 보낸다. 데스크톱 앱의 게시본이 없어도 보인다 */
export function CliDownload() {
  const t = useTranslations("desktopApp.cli");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-64 text-sm text-fg-2">{t("description")}</p>
        <a
          href={CLI_LATEST_RELEASE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-8 items-center justify-center gap-2 rounded-md border border-border px-3 text-xs font-medium text-fg hover:bg-surface-2"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          {t("open")}
        </a>
      </CardContent>
    </Card>
  );
}
