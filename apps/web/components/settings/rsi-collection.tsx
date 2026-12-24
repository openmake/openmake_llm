"use client";

/**
 * 설정 → 일반: 개선용 신호 수집 — 내 채팅·에이전트 작업의 신호를 모아도 되는지 본인이 정한다(기본 켜짐).
 * 끄면 이미 모은 신호가 지워지고 되돌릴 수 없어 먼저 확인을 받는다. 경로가 없는 서버에서는 보이지 않는다.
 */
import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Switch } from "@astryxdesign/core/Switch";
import { Card, CardContent } from "@/components/ui/primitives";
import { FieldRow } from "@/components/settings/field-row";
import { confirmDialog } from "@/lib/confirm-dialog";
import { useErrorText } from "@/lib/error-text";
import { RsiCollectionApi, rsiKeys } from "@/lib/rsi-admin";
import { notify } from "@/lib/toast";

export function RsiCollectionSetting() {
  const t = useTranslations("settings.rsiCollection");
  const format = useFormatter();
  const errorText = useErrorText();
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { data } = useQuery({ queryKey: rsiKeys.collection, queryFn: RsiCollectionApi.get });
  if (!data) return null;

  const change = async (next: boolean) => {
    if (!next && !(await confirmDialog({ title: t("confirmTitle"), message: t("confirm"), confirmLabel: t("turnOff"), tone: "danger" }))) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await RsiCollectionApi.set(next);
      client.setQueryData(rsiKeys.collection, saved);
      if (!next) notify({ tone: "success", message: t("turnedOff", { count: format.number(saved.deleted ?? 0) }) });
      // 수집을 끄면 카나리에 참여할 수 없다 — 아래 설정도 새 상태를 보인다
      await client.invalidateQueries({ queryKey: rsiKeys.canary });
    } catch (e) {
      setError(errorText(e, t("failed")) || t("failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardContent className="px-[17px] py-0">
        <FieldRow inline title={t("title")} description={data.retention_days ? `${t("description")} ${t("retention", { days: data.retention_days })}` : t("description")}>
          <Switch label={t("title")} isLabelHidden value={data.collecting} isDisabled={saving} onChange={(next) => void change(next)} />
        </FieldRow>
        {data.active === false && <p className="pb-3 pt-2.5 text-xs text-muted">{t("inactive")}</p>}
        {error && <p role="alert" className="pb-3 text-xs text-danger">{error}</p>}
      </CardContent>
    </Card>
  );
}
