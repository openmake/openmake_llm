"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import type { ComponentType } from "react";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Bell, BellRing, Bot, Cpu, ExternalLink, Gauge, KeyRound, Loader2, RotateCcw, Save, Search } from "lucide-react";
import {
  PageHeader,
  PageBody,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Badge,
  Button,
} from "@/components/ui/primitives";
import { ConfigTransfer } from "@/components/admin/config-transfer";
import { SameModelNotice } from "@/components/admin/rsi/same-model-notice";
import { AdminTabs } from "@/components/hub-tabs";
import { BROWSER_SITE_POLICY_SETTING_KEY, BrowserSitePolicyEditor } from "@/components/admin/browser-site-policy-editor";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import { useEnabledWebAddons } from "@/addons/registry";
import { useErrorText } from "@/lib/error-text";
import { rsiKeys } from "@/lib/rsi-admin";
import { confirmDialog } from "@/lib/confirm-dialog";

/* ── 타입 (백엔드 /api/admin/system-settings) ── */
/** Base 그룹 또는 add-on 이 기여한 그룹 이름 (서버 config/system-settings-registry 와 같은 값) */
type SettingGroup = string;
interface SettingView {
  key: string;
  group: SettingGroup;
  secret: boolean;
  requiresRestart: boolean;
  source: "db" | "env" | "default";
  isSet: boolean;
  value?: string;
  /** 키 발급 콘솔 URL — 있으면 바로가기 링크 노출 */
  issueUrl?: string;
  /** 외부 provider 연동 키 — 관리자 본인의 BYOK 행이 활성이면 true (설정 화면 등록분 포함) */
  byokActive?: boolean;
  /** byokActive 시 해당 키 prefix (마스킹 표시) */
  byokKeyPrefix?: string;
}
interface SettingsPayload {
  settings: SettingView[];
}

/** 자기 개선 사이클의 스위치 — 켜도 돌지 않는 모델 배정이면 이 줄 아래에서 알린다 */
const RSI_CYCLE_KEY = "RSI_CYCLE_ENABLED";
const BASE_GROUP_ORDER: SettingGroup[] = ["llm", "agent", "slo", "oauth", "search", "alerts", "push"];
const BASE_GROUP_ICONS: Record<SettingGroup, ComponentType<{ className?: string }>> = {
  oauth: KeyRound,
  search: Search,
  alerts: Bell,
  push: BellRing,
  llm: Cpu,
  agent: Bot,
  slo: Gauge,
};

const inputCls =
  "h-9 w-full rounded-md border border-border bg-surface-2 px-3 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none";

/** 설정 1행 — 출처 뱃지 + 입력 + 저장/초기화 */
/** 0 이 "한도 없음" 인 설정 */
const ZERO_IS_UNLIMITED = new Set(["LLM_HOURLY_TOKEN_LIMIT", "LLM_WEEKLY_TOKEN_LIMIT"]);

function SettingRow({ setting, busy, onSave, onReset }: {
  setting: SettingView;
  busy: boolean;
  onSave: (key: string, value: string) => void;
  onReset: (key: string) => void;
}) {
  const t = useTranslations("adminSystemSettings");
  const [draft, setDraft] = useState("");

  // 비시크릿은 현재 유효값을 프리필 — 시크릿은 항상 빈 입력(write-only)
  useEffect(() => {
    if (!setting.secret) setDraft(setting.value ?? "");
  }, [setting.secret, setting.value]);

  const sourceTone = setting.source === "db" ? "accent" : setting.source === "env" ? "neutral" : "neutral";
  const sourceLabel =
    setting.source === "db" ? t("sourceDb") : setting.source === "env" ? t("sourceEnv") : t("sourceDefault");
  const changed = setting.secret ? draft.trim().length > 0 : draft.trim() !== (setting.value ?? "");

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center">
      <div className="flex min-w-72 flex-wrap items-center gap-2">
        <code className="text-xs font-medium">{setting.key}</code>
        {setting.issueUrl && (
          <a
            href={setting.issueUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1 text-xs text-accent hover:underline"
            title={setting.issueUrl}
          >
            <ExternalLink className="h-3 w-3" aria-hidden />
            {t("issueLink")}
          </a>
        )}
        <Badge tone={sourceTone} className="shrink-0 whitespace-nowrap">{sourceLabel}</Badge>
        {setting.byokActive && (
          <Badge tone="accent" className="shrink-0 whitespace-nowrap" title={setting.byokKeyPrefix}>
            {t("byokLinked")}
          </Badge>
        )}
        {setting.requiresRestart && (
          <Badge tone="warn" className="shrink-0 whitespace-nowrap">{t("restartRequired")}</Badge>
        )}
        {ZERO_IS_UNLIMITED.has(setting.key) && (
          <span className="basis-full text-xs text-muted">{t("zeroIsUnlimited")}</span>
        )}
      </div>
      <input
        className={inputCls}
        type={setting.secret ? "password" : "text"}
        autoComplete="off"
        placeholder={
          setting.secret
            ? (setting.isSet || setting.byokActive) ? t("secretSetPlaceholder") : t("secretUnsetPlaceholder")
            : t("valuePlaceholder")
        }
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className="flex shrink-0 gap-1">
        <Button size="sm" className="whitespace-nowrap" disabled={busy || !changed}
          onClick={() => onSave(setting.key, draft.trim())}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
          {t("save")}
        </Button>
        {setting.source === "db" && (
          <Button variant="ghost" size="sm" className="whitespace-nowrap" disabled={busy}
            aria-label={t("reset")} title={t("resetHelp")}
            onClick={() => onReset(setting.key)}>
            <RotateCcw className="h-4 w-4" aria-hidden />
            {t("reset")}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * 운영 설정(system_settings) 관리 — admin 전용.
 * 우선순위 DB > env > 기본값. 시크릿은 write-only(값 재조회 불가), 변경은 audit 기록.
 */
interface HistoryRow { id: number; key: string; old_value: string | null; new_value: string | null; changed_by: string | null; changed_at: string }

/** 변경 이력(130) — 최근 50건. 시크릿 값은 서버가 *** 로 저장했다. */
function SettingsHistory() {
  const t = useTranslations("adminSystemSettings");
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open || rows !== null) return;
    ApiClient.get<ApiSuccess<{ history: HistoryRow[] }>>("/api/admin/system-settings/history?limit=50")
      .then((r) => setRows(r?.data?.history ?? []))
      .catch(() => setRows([]));
  }, [open, rows]);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          <span>{t("historyTitle")}</span>
          <Button size="sm" variant="outline" onClick={() => setOpen((v) => !v)}>{open ? t("historyHide") : t("historyShow")}</Button>
        </CardTitle>
      </CardHeader>
      {open && (
        <CardContent>
          {rows === null ? <Loader2 className="h-4 w-4 animate-spin text-muted" /> : rows.length === 0 ? (
            <p className="text-xs text-muted">{t("historyEmpty")}</p>
          ) : (
            <ul className="space-y-1 text-[11px] text-muted">
              {rows.map((h) => (
                <li key={h.id} className="rounded bg-bg-1 px-2 py-1">
                  <span className="text-fg">{h.key}</span> · {new Date(h.changed_at).toLocaleString()} · {h.changed_by ?? "—"}
                  <div className="truncate font-mono">{h.old_value ?? "—"} → {h.new_value ?? "—"}</div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      )}
    </Card>
  );
}

export default function AdminSystemSettingsPage() {
  const t = useTranslations("adminSystemSettings");
  const errorText = useErrorText();
  const client = useQueryClient();
  const [settings, setSettings] = useState<SettingView[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restartKeys, setRestartKeys] = useState<string[]>([]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await ApiClient.get<ApiSuccess<SettingsPayload>>("/api/admin/system-settings");
      setSettings(r?.data?.settings ?? []);
    } catch (e) {
      setError(errorText(e, t("loadError")));
    }
  }, [t, errorText]);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  async function save(key: string, value: string) {
    setBusyKey(key);
    setError(null);
    try {
      const r = await ApiClient.put<ApiSuccess<SettingsPayload & { requiresRestart: string[] }>>(
        "/api/admin/system-settings",
        { entries: { [key]: value } },
      );
      if (r?.data?.requiresRestart?.length) {
        setRestartKeys((prev) => [...new Set([...prev, ...r.data.requiresRestart])]);
      }
      await Promise.all([load(), client.invalidateQueries({ queryKey: rsiKeys.all })]);
    } catch (e) {
      setError(errorText(e, t("saveFailed")));
    } finally {
      setBusyKey(null);
    }
  }

  async function reset(key: string) {
    if (!(await confirmDialog({ message: t("resetConfirm", { key }), confirmLabel: t("reset"), tone: "danger" }))) return;
    setBusyKey(key);
    setError(null);
    try {
      await ApiClient.del(`/api/admin/system-settings/${key}`);
      await Promise.all([load(), client.invalidateQueries({ queryKey: rsiKeys.all })]);
    } catch (e) {
      setError(errorText(e, t("saveFailed")));
    } finally {
      setBusyKey(null);
    }
  }

  // 그룹 = Base 그룹 + 켜진 add-on 이 기여한 그룹 (서버도 꺼진 add-on 의 설정 키는 내려 주지 않는다)
  const enabledAddons = useEnabledWebAddons();
  const addonGroups = useMemo(() => enabledAddons.flatMap((a) => a.settingsGroups ?? []), [enabledAddons]);
  const GROUP_ORDER = useMemo(() => [...BASE_GROUP_ORDER, ...addonGroups.map((g) => g.group)], [addonGroups]);
  const GROUP_ICONS = useMemo(
    () => ({ ...BASE_GROUP_ICONS, ...Object.fromEntries(addonGroups.map((g) => [g.group, g.Icon])) }),
    [addonGroups],
  );

  const grouped = useMemo(() => {
    const map = new Map<SettingGroup, SettingView[]>();
    for (const g of GROUP_ORDER) map.set(g, []);
    for (const s of settings) map.get(s.group)?.push(s);
    return map;
  }, [settings, GROUP_ORDER]);

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />

      <AdminTabs />
      {/* workspace layout(main)이 overflow-hidden 이라 페이지가 자체 스크롤 컨테이너를 가져야 함
          (admin/alerts 등과 동일 관용구 — 누락 시 뷰포트 아래 내용 접근 불가) */}
      <PageBody>
        <div className="space-y-6">
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      {restartKeys.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-sm" role="status">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden />
          <span>{t("restartNotice", { keys: restartKeys.join(", ") })}</span>
        </div>
      )}

      {GROUP_ORDER.map((group) => {
        const items = grouped.get(group) ?? [];
        if (items.length === 0) return null;
        const Icon = GROUP_ICONS[group];
        return (
          <Card key={group}>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Icon className="h-4 w-4" aria-hidden />
                {t(`groups.${group}.title`)}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted">{t(`groups.${group}.description`)}</p>
              {items.map((s) => s.key === BROWSER_SITE_POLICY_SETTING_KEY ? (
                <BrowserSitePolicyEditor key={s.key} value={s.value} source={s.source} busy={busyKey === s.key}
                  onSave={(v) => save(s.key, v)} onReset={() => reset(s.key)} />
              ) : (
                <Fragment key={s.key}>
                  <SettingRow setting={s} busy={busyKey === s.key} onSave={save} onReset={reset} />
                  {s.key === RSI_CYCLE_KEY && <SameModelNotice />}
                </Fragment>
              ))}
            </CardContent>
          </Card>
        );
      })}

      <p className="text-xs text-muted">{t("priorityNote")}</p>
      <SettingsHistory />
      <ConfigTransfer />
        </div>
      </PageBody>
    </>
  );
}
