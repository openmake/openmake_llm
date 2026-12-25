"use client";

/**
 * 설정 → 일반: 개선용 신호 수집 — 내 채팅·에이전트 작업의 신호를 모아도 되는지 본인이 정한다(기본 켜짐).
 * 끄면 이미 모은 신호가 지워지고 되돌릴 수 없어 먼저 확인을 받는다. 고지의 전문도 여기서 다시 본다. 경로가 없는 서버에서는 보이지 않는다.
 */
import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Switch } from "@astryxdesign/core/Switch";
import { Button, Card, CardContent } from "@/components/ui/primitives";
import { RsiNoticeDialog, useRsiCollection } from "@/components/rsi-notice";
import { FieldRow } from "@/components/settings/field-row";
import { confirmDialog } from "@/lib/confirm-dialog";
import { useRequestErrorText } from "@/lib/error-text";
import { RsiCollectionApi } from "@/lib/rsi-admin";
import { notify } from "@/lib/toast";

export function RsiCollectionSetting() {
  const t = useTranslations("settings.rsiCollection");
  const format = useFormatter();
  const errorText = useRequestErrorText();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const { data, save, reread } = useRsiCollection();
  if (!data) return null;

  const change = async (next: boolean) => {
    if (!next && !(await confirmDialog({ title: t("confirmTitle"), message: t("confirm"), confirmLabel: t("turnOff"), tone: "danger" }))) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await RsiCollectionApi.set(next);
      save(saved);
      if (!next) notify({ tone: "success", message: t("turnedOff", { count: format.number(saved.deleted ?? 0) }) });
    } catch (e) {
      reread();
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
        {/* 고지를 모르는 옛 서버에서는 고지 줄을 두지 않는다 */}
        {data.current_notice_version !== undefined && (
          <div className="flex flex-wrap items-center gap-x-2 pb-2 pt-1 text-xs text-muted">
            {data.notice_enabled && data.collecting && (data.notice?.version ?? 0) < data.current_notice_version && <span>{t("noticeUnseen")}</span>}
            <Button size="sm" variant="ghost" className="-ml-3" onClick={() => setReading(true)}>{t("readNotice")}</Button>
          </div>
        )}
        {reading && <RsiNoticeDialog startFull onClose={() => setReading(false)} />}
        {error && <p role="alert" className="pb-3 text-xs text-danger">{error}</p>}
      </CardContent>
    </Card>
  );
}
