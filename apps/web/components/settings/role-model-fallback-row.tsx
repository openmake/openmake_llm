"use client";

/**
 * 모델 배정 화면 맨 위 한 줄 — 배정한 외부 역할 모델을 못 쓸 때(크레딧·한도·키·무응답) 로컬로 바꿀지 정한다.
 * 저장은 앱 설정(PUT /api/users/me/preferences `roleModelFallback`), 규칙은 백엔드 `config/role-model-fallback.ts`.
 * 같은 화면의 슬롯처럼 고르면 바로 저장하고 "{time} 저장됨" 을 남긴다. 조직 하한보다 느슨한 값은 고를 수 없다.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import type { ApiSuccess } from "@openmake/shared-types";
import { NativeSelect } from "@/components/ui/primitives";
import { ApiClient } from "@/lib/api-client";
import { useAppStore } from "@/lib/store";
import { useViewerKnown } from "@/lib/use-viewer-known";
import { cn } from "@/lib/utils";
import { toBcp47 } from "@/i18n/config";
import { useErrorText } from "@/lib/error-text";
import { SELECT_MIN_WIDTH_CLASS } from "./model-assignments-constants";

export const ROLE_MODEL_FALLBACK_MODES = ["ask", "auto", "never"] as const;
export type RoleModelFallbackMode = (typeof ROLE_MODEL_FALLBACK_MODES)[number];
/** 엄격한 순서(auto < ask < never) — 조직 하한보다 느슨한 값을 막는다(백엔드 ROLE_MODEL_FALLBACK_STRICTNESS 와 같다). */
const STRICTNESS: Readonly<Record<RoleModelFallbackMode, number>> = { auto: 0, ask: 1, never: 2 };

const isMode = (v: unknown): v is RoleModelFallbackMode => (ROLE_MODEL_FALLBACK_MODES as readonly unknown[]).includes(v);

/** PURE: 고를 수 있는 값인가 — 조직 하한이 있으면 그보다 엄격하거나 같아야 한다. */
export function isModeAllowed(mode: RoleModelFallbackMode, orgMin: RoleModelFallbackMode | null): boolean {
  return !orgMin || STRICTNESS[mode] >= STRICTNESS[orgMin];
}

interface PreferencesResponse {
  preferences: Record<string, unknown>;
  roleModelFallback?: { default: string; orgMin: string | null };
}

export function RoleModelFallbackRow() {
  const t = useTranslations("modelSwitch.setting");
  const tSettings = useTranslations("settings");
  const errorText = useErrorText();
  const bcp47 = toBcp47(useLocale());
  const currentUserId = useAppStore((st) => st.auth.currentUser?.id ?? null);
  const viewerKnown = useViewerKnown();
  const query = useQuery({
    queryKey: ["preferences", "roleModelFallback", currentUserId ?? "guest"],
    enabled: viewerKnown,
    queryFn: async () => (await ApiClient.get<ApiSuccess<PreferencesResponse>>("/api/users/me/preferences"))?.data ?? null,
  });
  const [picked, setPicked] = useState<RoleModelFallbackMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const info = query.data?.roleModelFallback;
  const defaultMode: RoleModelFallbackMode = isMode(info?.default) ? info.default : "ask";
  const orgMin = isMode(info?.orgMin) ? info.orgMin : null;
  const own = query.data?.preferences?.roleModelFallback;
  const ownMode = isMode(own) ? own : null;
  const shown: RoleModelFallbackMode = picked ?? ownMode ?? defaultMode;

  async function save(mode: RoleModelFallbackMode) {
    setPicked(mode);
    setSaving(true);
    setSavedAt(null);
    setSaveError(null);
    try {
      await ApiClient.put("/api/users/me/preferences", { roleModelFallback: mode });
      setSavedAt(new Date().toLocaleTimeString(bcp47));
      void query.refetch();
    } catch (e) {
      setPicked(null);
      setSaveError(errorText(e, t("saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-1 rounded-md border border-border p-3" data-testid="role-model-fallback-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor="role-model-fallback" className="text-sm font-medium text-fg">{t("label")}</label>
        <NativeSelect
          id="role-model-fallback"
          className={`w-auto ${SELECT_MIN_WIDTH_CLASS}`}
          value={shown}
          disabled={saving || query.isLoading}
          onChange={(e) => { if (isMode(e.target.value)) void save(e.target.value); }}
        >
          {ROLE_MODEL_FALLBACK_MODES.map((m) => (
            <option key={m} value={m} disabled={!isModeAllowed(m, orgMin)}>{t(m)}</option>
          ))}
        </NativeSelect>
      </div>
      <p className="text-xs text-muted">{t("hint")}</p>
      {!ownMode && !picked && !query.isLoading && <p className="text-xs text-muted">{t("default", { mode: t(defaultMode) })}</p>}
      {orgMin && <p className="text-xs text-muted">{t("orgMin", { mode: t(orgMin) })}</p>}
      {(saving || savedAt) && (
        <p className={cn("text-xs", saving ? "text-muted" : "text-success")} role="status">
          {saving ? tSettings("saving") : tSettings("savedAt", { time: savedAt ?? "" })}
        </p>
      )}
      {saveError && <p className="break-words text-xs text-danger" role="alert">{saveError}</p>}
    </div>
  );
}
