"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import {
  KeyRound,
  Plus,
  Trash2,
  Loader2,
  Copy,
  Check,
  RotateCw,
  AlertTriangle,
  Power,
  Eye,
  EyeOff,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Badge,
  PageHeader,
  PageBody,
  PageFrame,
  Table,
  Th,
  Td,
} from "@/components/ui/primitives";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import { COPY_FEEDBACK_RESET_MS } from "@/lib/constants/ui-limits";
import { useEnabledWebAddons } from "@/addons/registry";
import { DeveloperTabs } from "@/components/hub-tabs";
import { confirmDialog } from "@/lib/confirm-dialog";
import { useRequestErrorText } from "@/lib/error-text";
import { RemoteViewCard } from "@/components/api-access/remote-view-card";
import { ViewKeyDialog } from "@/components/api-access/view-key-dialog";

/* ── 타입 (백엔드 /api/api-keys 응답) ──────────────── */
interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  last_4: string;
  is_active: boolean;
  created_at: string;
  last_used_at: string | null;
  total_requests: number;
  scopes?: string[];
  expires_at?: string | null;
  /** 값을 다시 볼 수 있는가 — 이 기능 전에 만들었거나 비활성화한 적 있는 키는 값이 저장돼 있지 않다 */
  revealable?: boolean;
}

interface CreatedKey {
  key: string;
  api_key?: { revealable?: boolean };
  quick_start?: { curl: string; models_url: string; docs_url: string };
  /** 브리지(CLI·Companion) 전용 키 — 추론 API 예시 대신 연결 안내를 보인다(화면에서 정한다) */
  bridgeOnly?: boolean;
}

/** PURE: 브리지 스코프만 가진 키인가 — 이런 키는 추론 API 를 부를 수 없다. */
const isBridgeOnly = (scopes: readonly string[] | undefined): boolean => !!scopes && scopes.length > 0 && scopes.every((x) => x === "bridge");

const isExpired = (iso: string | null | undefined): boolean => !!iso && new Date(iso).getTime() <= Date.now();

function formatDate(iso: string | null | undefined, locale: string) {
  if (!iso) return "-";
  return new Date(iso).toLocaleDateString(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

/* ── 스코프 프리셋 (서버 허용 목록: config/api-key-scopes.ts ALLOWED_API_KEY_SCOPES + add-on 기여) ──
   full=전체(*), bridge=CLI 로컬 실행 전용, chat=추론 API 전용. 켜진 add-on 이 자기 프리셋을 더 얹는다
   (addons/types.ts ApiKeyScopePresetExtension — 라벨·힌트는 i18n `scope.<id>`·`scope.hint.<id>`). */
const BASE_SCOPE_PRESETS: Record<string, readonly string[]> = {
  full: ["*"],
  bridge: ["bridge"],
  chat: ["chat"],
};
type ScopePreset = string;

export default function ApiAccessPage() {
  const t = useTranslations("apiAccess");
  const errorText = useRequestErrorText();
  const locale = useLocale();

  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  // 이 서버에서 폰으로 PC 를 볼 수 있는가 — 켜진 서버만 알린다
  const [remoteView, setRemoteView] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newScope, setNewScope] = useState<ScopePreset>("full");
  const addonPresets = useEnabledWebAddons().flatMap((a) => a.apiKeyScopePresets ?? []);
  const scopePresets: Record<string, readonly string[]> = {
    ...BASE_SCOPE_PRESETS,
    ...Object.fromEntries(addonPresets.map((p) => [p.id, p.scopes])),
  };
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // 발급/순환 직후의 평문 키
  const [revealed, setRevealed] = useState<CreatedKey | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // "키 보기" 창 — 닫으면 언마운트돼 받은 값도 사라진다
  const [viewing, setViewing] = useState<ApiKeyRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await ApiClient.get<ApiSuccess<{ api_keys: ApiKeyRow[]; remote_view?: boolean }>>("/api/api-keys?include_inactive=true");
      setKeys(res?.data?.api_keys ?? []);
      setRemoteView(res?.data?.remote_view === true);
    } catch (e) {
      setError(errorText(e, t("loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [t, errorText]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    if (!newName.trim() || creating) return;
    setCreating(true);
    setError(null);
    try {
      const scopes = [...(scopePresets[newScope] ?? BASE_SCOPE_PRESETS.full)];
      const res = await ApiClient.post<ApiSuccess<CreatedKey>>("/api/api-keys", {
        name: newName.trim(),
        scopes,
      });
      setRevealed({ ...res.data, bridgeOnly: isBridgeOnly(scopes) });
      setNewName("");
      setNewScope("full");
      await load();
    } catch (e) {
      setError(errorText(e, t("createFailed")));
    } finally {
      setCreating(false);
    }
  };

  const toggle = async (k: ApiKeyRow) => {
    setBusyId(k.id);
    setError(null);
    try {
      await ApiClient.patch(`/api/api-keys/${k.id}`, { is_active: !k.is_active });
      await load();
    } catch (e) {
      setError(errorText(e, t("updateFailed")));
    } finally {
      setBusyId(null);
    }
  };

  const rotate = async (k: ApiKeyRow, messageKey: "rotateConfirm" | "viewUnavailableConfirm" = "rotateConfirm") => {
    if (!(await confirmDialog({ message: t(messageKey, { name: k.name }), confirmLabel: t("action.rotate"), tone: "danger" }))) return;
    setBusyId(k.id);
    setError(null);
    try {
      const res = await ApiClient.post<ApiSuccess<CreatedKey>>(`/api/api-keys/${k.id}/rotate`);
      setRevealed({ ...res.data, bridgeOnly: isBridgeOnly(k.scopes) });
      await load();
    } catch (e) {
      setError(errorText(e, t("rotateFailed")));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (k: ApiKeyRow) => {
    if (!(await confirmDialog({ message: t("deleteConfirm", { name: k.name }), confirmLabel: t("action.delete"), tone: "danger" }))) return;
    setBusyId(k.id);
    setError(null);
    try {
      await ApiClient.del(`/api/api-keys/${k.id}`);
      await load();
    } catch (e) {
      setError(errorText(e, t("deleteFailed")));
    } finally {
      setBusyId(null);
    }
  };

  const copy = async (text: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(tag);
      setTimeout(() => setCopied((c) => (c === tag ? null : c)), COPY_FEEDBACK_RESET_MS);
    } catch {
      /* clipboard 미허용 환경 — 무시 */
    }
  };

  return (
    // 쪽 틀(PageFrame)이 <main> 의 직접 자식으로 스크롤 영역을 만든다 — 개발자 허브(문서 · API 접근 · 데스크톱 앱)는
    // 탭을 오가도 머리가 그 자리에 있게 같은 폭(wide 1120)이고, 키 표가 좁아지지 않는다.
    <PageFrame width="wide">
      <PageHeader title={t("title")} description={t("subtitle")} />
      <DeveloperTabs />

      <PageBody className="space-y-5">
        {error && (
          <div className="flex items-center gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </div>
        )}

        {/* 발급/순환 직후 평문 키 배너 */}
        {revealed && (
          <Card className="border-warn">
            <CardHeader className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2 text-warn">
                <AlertTriangle className="h-4 w-4" />
                {t("reveal.title")}
              </CardTitle>
              <button
                onClick={() => setRevealed(null)}
                className="text-xs text-muted hover:text-fg"
              >
                {t("reveal.dismiss")}
              </button>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-muted">{t(revealed.api_key?.revealable ? "reveal.viewLater" : "reveal.warning")}</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 overflow-x-auto rounded-md border border-border bg-surface-2 px-3 py-2 font-mono text-xs text-fg">
                  {revealed.key}
                </code>
                <Button size="sm" variant="outline" onClick={() => copy(revealed.key, "key")}>
                  {copied === "key" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied === "key" ? t("reveal.copied") : t("reveal.copyKey")}
                </Button>
              </div>
              {revealed.bridgeOnly && <p className="text-xs text-fg-2">{/* 새 탭 — 이 화면을 떠나면 키를 다시 볼 수 없을 수 있다 */}{t.rich("reveal.bridgeHint", { link: (chunks) => <Link href="/desktop-app" target="_blank" className="text-accent hover:underline">{chunks}</Link> })}</p>}
              {revealed.quick_start && !revealed.bridgeOnly && (
                <div>
                  <p className="mb-1 text-xs font-medium text-fg-2">{t("reveal.curlTitle")}</p>
                  <div className="relative">
                    <pre className="overflow-x-auto rounded-md border border-border bg-surface-2 px-3 py-2 font-mono text-[11px] leading-relaxed text-fg-2">
                      {revealed.quick_start.curl}
                    </pre>
                    <button
                      onClick={() => copy(revealed.quick_start!.curl, "curl")}
                      className="absolute right-2 top-2 rounded bg-surface px-1.5 py-1 text-muted hover:text-fg"
                      aria-label={t("reveal.copyCurl")}
                    >
                      {copied === "curl" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* 새 키 발급 */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-accent" />
              {t("createTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void create();
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                maxLength={100}
                placeholder={t("namePlaceholder")}
                className="min-w-[180px] flex-1 rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg outline-none transition placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-[var(--accent-ring)]"
              />
              <select
                value={newScope}
                onChange={(e) => setNewScope(e.target.value as ScopePreset)}
                aria-label={t("scope.label")}
                className="rounded-md border border-border bg-surface px-2 py-2 text-sm text-fg outline-none focus:border-accent focus:ring-2 focus:ring-[var(--accent-ring)]"
              >
                <option value="full">{t("scope.full")}</option>
                <option value="bridge">{t("scope.bridge")}</option>
                <option value="chat">{t("scope.chat")}</option>
                {addonPresets.map((p) => (
                  <option key={p.id} value={p.id}>{t(`scope.${p.id}`)}</option>
                ))}
              </select>
              <Button type="submit" disabled={!newName.trim() || creating}>
                {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                {t("createButton")}
              </Button>
              <p className="w-full text-xs text-muted">{t(`scope.hint.${newScope}`)}</p>
            </form>
          </CardContent>
        </Card>

        {/* 키 목록 */}
        <Card>
          <CardHeader>
            <CardTitle>{t("listTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="px-0 py-0">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("loading")}
              </div>
            ) : keys.length === 0 ? (
              <div className="py-10 text-center text-sm text-muted">{t("empty")}</div>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>{t("col.name")}</Th>
                    <Th>{t("col.key")}</Th>
                    <Th>{t("col.status")}</Th>
                    <Th>{t("col.created")}</Th>
                    <Th>{t("col.lastUsed")}</Th>
                    <Th className="text-right">{t("col.requests")}</Th>
                    <Th className="text-right">{t("col.actions")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {keys.map((k) => (
                    <tr key={k.id}>
                      <Td className="font-medium text-fg">{k.name}</Td>
                      <Td className="font-mono text-xs">
                        {k.key_prefix}
                        {"•".repeat(8)}
                        {k.last_4}
                      </Td>
                      <Td>
                        {k.is_active ? (
                          <Badge tone="success">{t("status.active")}</Badge>
                        ) : (
                          <Badge tone="neutral">{t("status.inactive")}</Badge>
                        )}
                      </Td>
                      <Td>{formatDate(k.created_at, locale)}</Td>
                      <Td>{k.last_used_at ? formatDate(k.last_used_at, locale) : t("neverUsed")}</Td>
                      <Td className="text-right tabular-nums">{k.total_requests}</Td>
                      <Td className="text-right">
                        <div className="inline-flex items-center gap-1">
                          {k.revealable ? (
                            <button
                              onClick={() => setViewing(k)}
                              disabled={busyId === k.id}
                              title={t("action.view")}
                              aria-label={t("action.view")}
                              className="grid h-7 w-7 place-items-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg disabled:opacity-40"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                          ) : k.is_active && !isExpired(k.expires_at) ? (
                            <button
                              onClick={() => rotate(k, "viewUnavailableConfirm")}
                              disabled={busyId === k.id}
                              title={t("action.viewUnavailable")}
                              aria-label={t("action.viewUnavailable")}
                              className="grid h-7 w-7 place-items-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg disabled:opacity-40"
                            >
                              <EyeOff className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                          <button
                            onClick={() => toggle(k)}
                            disabled={busyId === k.id}
                            title={k.is_active ? t("action.deactivate") : t("action.activate")}
                            className="grid h-7 w-7 place-items-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg disabled:opacity-40"
                          >
                            <Power className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={() => rotate(k)}
                            disabled={busyId === k.id || !k.is_active}
                            title={k.is_active ? t("action.rotate") : t("action.rotateInactive")}
                            className="grid h-7 w-7 place-items-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg disabled:opacity-40"
                          >
                            <RotateCw className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={() => remove(k)}
                            disabled={busyId === k.id}
                            title={t("action.delete")}
                            className="grid h-7 w-7 place-items-center rounded-md text-muted transition hover:bg-danger-soft hover:text-danger disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardContent>
        </Card>
        {remoteView && <RemoteViewCard />}
        {viewing && (
          <ViewKeyDialog
            key={viewing.id}
            keyId={viewing.id}
            name={viewing.name}
            copied={copied === "view"}
            onCopy={(value) => copy(value, "view")}
            onClose={() => setViewing(null)}
          />
        )}
      </PageBody>
    </PageFrame>
  );
}
