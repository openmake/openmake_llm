"use client";

/**
 * 설정 → 일반: 개선 지침 미리 받기 — 시험 중인 지침을 내 채팅·에이전트 작업에 먼저 받을지 본인이 정한다(기본 꺼짐).
 * 서버가 참여를 받지 않으면(주입 꺼짐·참여자 단계 없음·아직 배포 안 됨) 보이지 않는다. 이미 참여 중이면 끌 수 있게 남긴다.
 * 본인이 신호 수집을 꺼서 켤 수 없으면 숨기지 않고 무엇을 켜야 하는지 적는다.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Switch } from "@astryxdesign/core/Switch";
import { Card, CardContent } from "@/components/ui/primitives";
import { FieldRow } from "@/components/settings/field-row";
import { useErrorText } from "@/lib/error-text";
import { RsiCanaryApi, rsiConflictCode, rsiKeys } from "@/lib/rsi-admin";

export function RsiCanaryOptIn() {
  const t = useTranslations("settings.rsiCanary");
  const errorText = useErrorText();
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { data } = useQuery({ queryKey: rsiKeys.canary, queryFn: RsiCanaryApi.get });
  /** 본인이 풀 수 있는 까닭 — 켤 수 없어도 숨기지 않고 무엇을 하면 되는지 알린다 */
  const own = data?.blocked_by === "collection_off" ? "collectionOff" : data?.blocked_by === "notice_unseen" ? "noticeUnseen" : null;
  if (!data || (!data.available && !data.opted_in && !own)) return null;
  const notice = data.available ? null : !own ? "notAccepting" : data.opted_in ? (`${own}Joined` as const) : own;

  const change = async (next: boolean) => {
    setSaving(true);
    setError(null);
    try {
      client.setQueryData(rsiKeys.canary, await RsiCanaryApi.set(next));
    } catch (e) {
      const code = rsiConflictCode(e);
      setError(code === "canary_not_open" ? t("notAccepting") : code === "canary_collection_off" ? t("collectionOff") : code === "canary_notice_unseen" ? t("noticeUnseen") : errorText(e, t("failed")) || t("failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardContent className="px-[17px] py-0">
        <FieldRow inline title={t("title")} description={t("description")}>
          <Switch label={t("title")} isLabelHidden value={data.opted_in} isDisabled={saving || (!data.available && !data.opted_in)} onChange={(next) => void change(next)} />
        </FieldRow>
        {notice && <p className="pb-3 pt-2.5 text-xs text-muted">{t(notice)}</p>}
        {error && <p role="alert" className="pb-3 text-xs text-danger">{error}</p>}
      </CardContent>
    </Card>
  );
}
