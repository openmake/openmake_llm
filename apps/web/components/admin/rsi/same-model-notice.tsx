"use client";

/** 제안과 비평이 같은 모델이라 사이클을 켜도 돌지 않는다는 안내 — 켜기 전에 자기 개선 화면과 시스템 설정의 그 스위치 옆에서 알린다 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { RsiAdminApi, rsiKeys } from "@/lib/rsi-admin";

export function SameModelNotice() {
  const t = useTranslations("adminRsi.cycles");
  const { data } = useQuery({ queryKey: rsiKeys.config, queryFn: RsiAdminApi.config, staleTime: 0 });
  if (!data?.same_model_critic) return null;
  return (
    <p role="status" data-testid="rsi-same-model" className="break-words rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
      {t("sameModelAhead")} <Link href="/admin/model-roles" className="font-medium underline">{t("openModelRoles")}</Link>
    </p>
  );
}
