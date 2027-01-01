"use client";

import { Smartphone } from "lucide-react";
import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";

/** 폰에서 PC 보기 안내 — 짝짓기는 PC 가 띄운 QR 로만 시작한다. 이미 짝지은 폰은 여기서 바로 연다. */
export function RemoteViewCard() {
  const t = useTranslations("apiAccess.remoteView");
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Smartphone className="h-4 w-4 text-accent" />
          {t("title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm text-fg-2">
        <p>{t("about")}</p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>{t("key")}</li>
          <li>{t("qr")}</li>
          <li>{t("scan")}</li>
        </ol>
        {/* 폰 화면은 머리와 CSP 가 이 화면과 달라 문서를 새로 받아야 한다 — Link 는 이 화면의 것을 그대로 둔 채 옮긴다 */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/remote" className="inline-block font-medium text-accent underline underline-offset-2">
          {t("open")}
        </a>
      </CardContent>
    </Card>
  );
}
