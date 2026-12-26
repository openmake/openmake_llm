"use client";

import { useTranslations } from "next-intl";
import { Switch } from "@astryxdesign/core/Switch";
import { Card, CardContent } from "@/components/ui/primitives";
import { FieldRow } from "@/components/settings/field-row";
import { chooseAnalytics, GA_MEASUREMENT_IDS, useAnalyticsState } from "@/lib/analytics";

/** 설정 → 일반: 방문 통계 — 이 브라우저에만 적용된다(로그인하지 않아도 바꿀 수 있다). 통계 ID 가 없는 서버에서는 보이지 않는다. */
export function AnalyticsSetting() {
  const t = useTranslations("settings.analytics");
  const { running } = useAnalyticsState();
  if (GA_MEASUREMENT_IDS.length === 0) return null;
  return (
    <Card>
      <CardContent className="px-[17px] py-0">
        <FieldRow inline title={t("title")} description={t("description")}>
          <Switch label={t("title")} isLabelHidden value={running} onChange={(on) => chooseAnalytics(on ? "granted" : "denied")} />
        </FieldRow>
      </CardContent>
    </Card>
  );
}
