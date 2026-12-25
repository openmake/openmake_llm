"use client";

import { useTranslations } from "next-intl";
import { PageHeader, PageBody, PageFrame } from "@/components/ui/primitives";
import { DeveloperTabs } from "@/components/hub-tabs";
import { CliDownload } from "@/components/desktop-app/cli-download";
import { DesktopAppDownloads } from "@/components/desktop-app/desktop-app-downloads";

/** 개발자 허브 — 데스크톱 앱(Companion)과 터미널 CLI 내려받기 */
export default function DesktopAppPage() {
  const t = useTranslations("desktopApp");
  return (
    // 쪽 틀(PageFrame)이 <main> 의 직접 자식으로 스크롤 영역을 만든다 — 개발자 허브 탭끼리 같은 폭(wide)이라 머리가 움직이지 않는다.
    <PageFrame width="wide">
      <PageHeader title={t("title")} description={t("subtitle")} />
      <DeveloperTabs />
      <PageBody className="space-y-5">
        <DesktopAppDownloads />
        <CliDownload />
      </PageBody>
    </PageFrame>
  );
}
