/**
 * @module lib/provider-name
 * @description 외부 모델 제공자의 이름 — 대개 고유 이름이라 서버의 것을 쓰고, 서버가 한국어 설명을 붙인 것만 `providerNames` 로 옮긴다.
 */
import { useCallback } from "react";
import { useTranslations } from "next-intl";

export function useProviderName(): (id: string, serverName?: string) => string {
  const t = useTranslations("providerNames");
  return useCallback((id: string, serverName?: string) => (t.has(id) ? t(id) : serverName || id), [t]);
}
