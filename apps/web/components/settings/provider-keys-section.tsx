"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import {
  KeyRound,
  Plus,
  Trash2,
  Loader2,
  X,
  Save,
  AlertTriangle,
  ShieldCheck,
  ExternalLink,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Badge,
  Input,
  NativeSelect,
  Table,
  Th,
  Td,
} from "@/components/ui/primitives";
import { EXTERNAL_KEYS_ID } from "./model-assignments-constants";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import { useProviderName } from "@/lib/provider-name";
import { notify } from "@/lib/toast";
import { toBcp47 } from "@/i18n/config";
import { useErrorText } from "@/lib/error-text";
import { refreshModelSetupDependents } from "@/lib/model-setup-queries";
import { confirmDialog } from "@/lib/confirm-dialog";

/* ── 타입 (백엔드 /api/external-keys 응답) ──────────────── */
type SdkType = "anthropic" | "openai-compatible";

interface UserKey {
  display_name: string;
  key_prefix: string;
  base_url: string | null;
  auth_method?: "api_key" | "oauth";
  oauth_account_id?: string | null;
  last_validation_ok: boolean | null;
  last_used_at: string | null;
  created_at: string;
  /** 사용자 켜기·끄기 — provider 수준 enabled(카탈로그 값)와 다르다. 꺼진 키는 삭제한 키처럼 쓰이지 않는다 */
  enabled: boolean;
}

interface ProviderEntry {
  provider_id: string;
  display_name: string;
  sdk_type: SdkType;
  auth_methods?: Array<"api_key" | "oauth">;
  default_base_url: string | null;
  help_text?: string;
  /** 공급자 홈페이지 · API 키 발급(또는 로그인) 페이지 · 로고 — 백엔드 카탈로그(external-providers.ts) 제공 */
  homepage?: string;
  key_url?: string | null;
  logo?: string;
  user_key: UserKey | null;
}

/** OAuth 디바이스 플로우 시작 응답 (backend external-oauth.routes) */
interface OAuthStartData {
  device_auth_id: string;
  user_code: string;
  verification_url: string;
  interval_sec: number;
}

/** 사용량 요약 응답 (backend GET /api/external-keys/usage/summary) */
interface UsageSummaryData {
  days: number;
  totals_by_provider: Array<{
    provider_id: string;
    call_count: number;
    input_tokens: number;
    output_tokens: number;
  }>;
}

/** provider_id → 최근 사용량 (표시용 집계) */
interface ProviderUsage {
  calls: number;
  tokens: number;
}

/** SdkType → 번역 키 (렌더 시 t() 로 해석) */
const SDK_LABEL_KEY: Record<SdkType, string> = {
  anthropic: "sdkType.anthropic",
  "openai-compatible": "sdkType.openaiCompatible",
};

function formatDate(iso: string | null | undefined, locale: string) {
  if (!iso) return "-";
  return new Date(iso).toLocaleDateString(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

/**
 * 외부 LLM 공급자(BYOK) 키 관리 — 구 /api-keys 페이지 본문을 설정 '모델' 탭으로 흡수한 것
 * (2026-07-11 사이드바 통폐합). 구 라우트 /api-keys 는 /settings?tab=model 로 redirect.
 */
export function ProviderKeysSection() {
  const t = useTranslations("apiKeys");
  const errorText = useErrorText();
  const providerName = useProviderName();
  const pt = useTranslations("providerKeys");
  const locale = toBcp47(useLocale());
  const queryClient = useQueryClient();
  /** 키가 바뀌면 고를 수 있는 모델과, 그 키로 되던(안 되던) 기능의 상태가 함께 바뀐다 */
  const refreshModels = () => {
    void queryClient.invalidateQueries({ queryKey: ["models"] });
    refreshModelSetupDependents(queryClient);
  };
  const [providers, setProviders] = useState<ProviderEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  /** 연결 스트립에서 고른 공급자 — 폼을 그 공급자로 열어 준다(키 입력 또는 OAuth 로그인) */
  const [formProviderId, setFormProviderId] = useState<string | null>(null);
  /** 칩으로 다른 공급자를 고를 때마다 올린다 — 앞 공급자에 입력하던 키가 새 공급자로 저장되지 않게 폼을 새로 연다 */
  const [formSeq, setFormSeq] = useState(0);
  const [usage, setUsage] = useState<Record<string, ProviderUsage>>({});
  const [usageDays, setUsageDays] = useState(30);
  const [validating, setValidating] = useState<Record<string, boolean>>({});
  const [validateMsg, setValidateMsg] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  const [toggling, setToggling] = useState<Record<string, boolean>>({});

  // 요청 순번 — 늦게 온 옛 응답이 새 응답을 덮지 않게 마지막 요청의 응답만 반영한다
  const loadSeq = useRef(0);

  /** quiet: 표를 로딩 표시로 바꾸지 않고 목록만 갱신한다(토글 뒤 — 스위치 초점·aria-checked 유지). */
  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    const seq = ++loadSeq.current;
    if (!opts?.quiet) setLoading(true);
    setError(null);
    try {
      const res = await ApiClient.get<ApiSuccess<{ providers: ProviderEntry[] }>>(
        "/api/external-keys",
      );
      if (seq !== loadSeq.current) return;
      setProviders((res?.data?.providers ?? []).map((p) => ({ ...p, display_name: providerName(p.provider_id, p.display_name) })));
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setError(errorText(e, t("loadError")));
      // 비로그인/오류 — 목업 주입 금지(가짜 '활성' 키가 실제 등록으로 오인됨). 빈 목록 + 에러 표시.
      // 조용한 다시 읽기(토글 뒤)의 실패는 목록을 유지한다 — 바뀐 행은 PATCH 응답으로 이미 갱신했다.
      if (!opts?.quiet) setProviders([]);
    } finally {
      // 마지막 요청이 로딩 표시를 끝낸다(옛 요청이 늦게 끝나도 새 요청의 로딩을 끄지 않게)
      if (seq === loadSeq.current) setLoading(false);
    }
    // 사용량 요약은 부가 정보 — 실패해도 키 목록 표시를 막지 않는다(fail-soft).
    try {
      const u = await ApiClient.get<ApiSuccess<UsageSummaryData>>(
        "/api/external-keys/usage/summary",
      );
      if (seq !== loadSeq.current) return;
      const map: Record<string, ProviderUsage> = {};
      for (const row of u?.data?.totals_by_provider ?? []) {
        map[row.provider_id] = {
          calls: row.call_count,
          tokens: row.input_tokens + row.output_tokens,
        };
      }
      setUsage(map);
      if (u?.data?.days) setUsageDays(u.data.days);
    } catch {
      if (seq === loadSeq.current) setUsage({});
    }
    // locale 변경(t) 시 목업 폴백 라벨 재생성
  }, [t, errorText, providerName]);

  const handleValidate = useCallback(
    async (providerId: string) => {
      setValidating((v) => ({ ...v, [providerId]: true }));
      setValidateMsg((m) => {
        const next = { ...m };
        delete next[providerId];
        return next;
      });
      try {
        await ApiClient.post(`/api/external-keys/${providerId}/validate`, {});
        setValidateMsg((m) => ({
          ...m,
          [providerId]: { ok: true, text: pt("validateOk") },
        }));
      } catch (e) {
        setValidateMsg((m) => ({
          ...m,
          [providerId]: {
            ok: false,
            text: pt("validateFailed", {
              error: errorText(e, pt("error")),
            }),
          },
        }));
      } finally {
        setValidating((v) => ({ ...v, [providerId]: false }));
        // 검증 결과가 last_validation_ok 에 기록됨 — 상태 뱃지 갱신 위해 재조회.
        await load();
      }
    },
    [pt, load, errorText],
  );

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  async function handleDelete(providerId: string, displayName: string) {
    if (!(await confirmDialog({ message: t("deleteConfirm", { name: displayName }), confirmLabel: t("deleteAria"), tone: "danger" }))) return;
    try {
      await ApiClient.del(`/api/external-keys/${providerId}`);
      await load();
      // 키 삭제로 해당 provider 모델이 목록에서 빠짐 — 기본 모델 picker/컴포저 즉시 반영
      refreshModels();
    } catch (e) {
      notify({
        tone: "error",
        message: t("deleteFailed", {
          error: errorText(e, t("serverError")),
        }),
      });
    }
  }

  async function handleToggle(providerId: string, enabled: boolean) {
    setToggling((v) => ({ ...v, [providerId]: true }));
    try {
      const res = await ApiClient.patch<ApiSuccess<{ provider_id: string; enabled: boolean }>>(
        `/api/external-keys/${providerId}`,
        { enabled },
      );
      // PATCH 응답으로 그 행만 먼저 갱신 — 뒤의 조용한 다시 읽기가 실패해도 스위치가 서버 값을 보인다
      const row = res?.data;
      if (row) {
        setProviders((ps) => ps.map((p) => (p.provider_id === row.provider_id && p.user_key
          ? { ...p, user_key: { ...p.user_key, enabled: row.enabled } }
          : p)));
      }
      await load({ quiet: true });
      // 끄면 그 provider 모델이 목록에서 빠지고, 켜면 돌아온다 — 기본 모델 picker/컴포저 즉시 반영
      refreshModels();
    } catch (e) {
      notify({
        tone: "error",
        message: pt("toggleFailed", {
          error: errorText(e, t("serverError")),
        }),
      });
    } finally {
      setToggling((v) => ({ ...v, [providerId]: false }));
    }
  }

  const registered = providers.filter((p) => p.user_key);
  // 폼이 보고 있는 공급자 — 칩 선택 표시와 폼 드롭다운이 같은 값을 본다
  // ("새 키 추가" 로 열면 아직 연결하지 않은 첫 공급자)
  const activeProviderId =
    formProviderId ?? (providers.find((p) => !p.user_key) ?? providers[0])?.provider_id ?? "anthropic";

  return (
    <div className="space-y-6">
      {/* 연결 가능한 공급자 스트립 — www 의 "이런 AI를 연결합니다" 와 같은 로고·이름.
          칩을 누르면 그 공급자로 키 입력(OAuth 는 로그인) 폼이 열리고, 옆 링크는 공급자의
          키 발급/인증 페이지로 간다(key_url, 없으면 homepage). */}
      {!loading && providers.length > 0 && (
        <ProviderStrip
          providers={providers}
          activeId={showForm ? activeProviderId : null}
          onConnect={(id) => {
            if (!showForm || id !== activeProviderId) setFormSeq((n) => n + 1);
            setFormProviderId(id);
            setShowForm(true);
          }}
        />
      )}

      {showForm && (
        <AddKeyForm
          key={formSeq}
          providers={providers}
          providerId={activeProviderId}
          onProviderChange={setFormProviderId}
          onClose={() => setShowForm(false)}
          onSaved={async () => {
            setShowForm(false);
            await load();
            // 키 등록 직후 새 provider 모델이 기본 모델 picker 에 바로 나타나도록
            refreshModels();
          }}
        />
      )}

      <Card id={EXTERNAL_KEYS_ID}>
        <CardHeader className="flex items-center justify-between">
          <div>
            <CardTitle>{t("title")}</CardTitle>
            <p className="mt-1 text-xs text-muted">{t("description")}</p>
          </div>
          <div className="flex items-center gap-2">
            {error && (
              <span className="inline-flex items-center gap-1 text-xs text-warn">
                <AlertTriangle className="h-3.5 w-3.5" />
                {t("loadError")}
              </span>
            )}
            <Button
              size="sm"
              onClick={() => {
                setFormProviderId(null);
                setFormSeq((n) => n + 1);
                setShowForm((v) => !v);
              }}
            >
              {showForm ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              {showForm ? t("close") : t("addKey")}
            </Button>
          </div>
        </CardHeader>
            <CardContent className="px-0 py-0">
              {loading ? (
                <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t("loading")}
                </div>
              ) : registered.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-12 text-center">
                  <KeyRound className="h-8 w-8 text-faint" />
                  <p className="text-sm font-medium text-fg">
                    {t("emptyTitle")}
                  </p>
                  <p className="text-xs text-muted">{t("emptyDesc")}</p>
                </div>
              ) : (
                <Table>
                  <thead>
                    {/* 헤더 글자가 세로로 꺾이던 것 — 줄바꿈 대신 가로 스크롤 */}
                    <tr className="whitespace-nowrap">
                      <Th>{t("col.provider")}</Th>
                      <Th>{t("col.name")}</Th>
                      <Th>{t("col.key")}</Th>
                      <Th>{t("col.createdAt")}</Th>
                      <Th>{t("col.status")}</Th>
                      <Th className="text-right">{t("col.actions")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {registered.map((p) => {
                      const k = p.user_key!;
                      const ok = k.last_validation_ok;
                      const u = usage[p.provider_id];
                      const vMsg = validateMsg[p.provider_id];
                      return (
                        <tr key={p.provider_id}>
                          <Td className="text-fg">
                            <div className="flex items-center gap-2 font-medium">
                              {p.logo && (
                                <Image src={p.logo} alt="" width={20} height={20} className="h-5 w-5 shrink-0" />
                              )}
                              <span>{p.display_name}</span>
                              <ProviderSiteLink provider={p} />
                            </div>
                            <div className="text-xs text-muted">
                              {t(SDK_LABEL_KEY[p.sdk_type])}
                            </div>
                            {u && u.calls > 0 && (
                              <div className="mt-0.5 text-xs text-muted">
                                {pt("usageSummary", {
                                  days: usageDays,
                                  calls: u.calls.toLocaleString(locale),
                                  tokens: u.tokens.toLocaleString(locale),
                                })}
                              </div>
                            )}
                          </Td>
                          <Td className="whitespace-nowrap">{k.display_name}</Td>
                          <Td className="whitespace-nowrap font-mono text-xs">
                            {k.key_prefix}
                            {"•".repeat(12)}
                          </Td>
                          {/* 날짜·상태·작업은 폭이 모자라도 글자를 꺾지 않는다 — "2026. 05. 08." 이 3줄로
                              쪼개지던 것(1440px 실측). 모자라면 Table 의 가로 스크롤에 맡긴다 */}
                          <Td className="whitespace-nowrap">{formatDate(k.created_at, locale)}</Td>
                          <Td className="whitespace-nowrap">
                            {/* 꺼진 키는 검증 상태 대신 "꺼짐" 하나 — 상태는 서버 값(user_key.enabled)만 본다 */}
                            {!k.enabled ? (
                              <Badge tone="neutral">{pt("disabled")}</Badge>
                            ) : ok === false ? (
                              <Badge tone="danger">
                                {t("status.validationFailed")}
                              </Badge>
                            ) : ok ? (
                              <Badge tone="success">{t("status.active")}</Badge>
                            ) : (
                              <Badge tone="neutral">
                                {t("status.unverified")}
                              </Badge>
                            )}
                          </Td>
                          <Td className="whitespace-nowrap text-right">
                            <div className="flex flex-nowrap items-center justify-end gap-1">
                              <KeyEnabledSwitch
                                checked={k.enabled}
                                disabled={!!toggling[p.provider_id]}
                                label={pt("toggleLabel", { name: p.display_name })}
                                title={pt(k.enabled ? "toggleOff" : "toggleOn", { name: p.display_name })}
                                onChange={(next) => void handleToggle(p.provider_id, next)}
                              />
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={validating[p.provider_id] || !k.enabled}
                                onClick={() => void handleValidate(p.provider_id)}
                              >
                                {validating[p.provider_id] ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                  <ShieldCheck className="h-4 w-4" />
                                )}
                                {pt("validate")}
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("deleteAria")}
                                onClick={() =>
                                  handleDelete(p.provider_id, p.display_name)
                                }
                              >
                                <Trash2 className="h-4 w-4 text-danger" />
                              </Button>
                            </div>
                            {vMsg && (
                              <p
                                className={`mt-1 text-xs ${
                                  vMsg.ok ? "text-success" : "text-danger"
                                }`}
                              >
                                {vMsg.text}
                              </p>
                            )}
                          </Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              )}
            </CardContent>
      </Card>
    </div>
  );
}

/* ── 키 켜기·끄기 스위치 (설정 화면 스위치와 같은 모양) ───────── */
function KeyEnabledSwitch({
  checked,
  disabled,
  label,
  title,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  label: string;
  title: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      // disabled 대신 aria-disabled — 요청 중에도 초점이 남고, 눌러도 아래에서 무시한다
      aria-disabled={disabled}
      onClick={() => {
        if (disabled) return;
        onChange(!checked);
      }}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-pill transition aria-disabled:opacity-50 ${
        checked ? "bg-accent" : "bg-surface-3"
      }`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-pill bg-white shadow-1 transition ${
          checked ? "translate-x-5" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

/* ── 인라인 키 추가 폼 ──────────────────────────────────── */
function AddKeyForm({
  providers,
  providerId,
  onProviderChange,
  onClose,
  onSaved,
}: {
  providers: ProviderEntry[];
  /** 연결 스트립·드롭다운이 함께 쓰는 선택 값(부모 소유) */
  providerId: string;
  onProviderChange: (providerId: string) => void;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const t = useTranslations("apiKeys");
  const errorText = useErrorText();
  const pt = useTranslations("providerKeys");
  const formRef = useRef<HTMLDivElement>(null);
  const keyOf = (id: string) => providers.find((p) => p.provider_id === id)?.user_key;
  const [displayName, setDisplayName] = useState(keyOf(providerId)?.display_name ?? "");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(keyOf(providerId)?.base_url ?? "");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // 폼이 화면 밖에서 열리면 칩을 눌러도 아무 일도 없는 것처럼 보인다
  useEffect(() => {
    formRef.current?.scrollIntoView?.({ block: "nearest" });
  }, []);

  /** 공급자를 바꾸면 그 공급자에 저장된 이름·주소로 채운다(사용자가 고친 값은 그대로 둔다) */
  function changeProvider(next: string) {
    const prevKey = keyOf(providerId);
    const nextKey = keyOf(next);
    if (displayName === (prevKey?.display_name ?? "")) setDisplayName(nextKey?.display_name ?? "");
    // 주소는 공급자마다 다르다 — 앞 공급자의 주소로 저장되지 않게 늘 바꾼다
    setBaseUrl(nextKey?.base_url ?? "");
    onProviderChange(next);
  }

  const selected = providers.find((p) => p.provider_id === providerId);
  const replacing = !!selected?.user_key;
  const isOAuthOnly =
    !!selected?.auth_methods &&
    selected.auth_methods.includes("oauth") &&
    !selected.auth_methods.includes("api_key");

  async function handleSubmit() {
    if (!displayName.trim() || apiKey.trim().length < 8) {
      setFormError(t("validationError"));
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const res = await ApiClient.post<
        { success: boolean; data?: { validated?: boolean; validation_error?: string | null } }
      >(`/api/external-keys/${providerId}`, {
        sdk_type: selected?.sdk_type ?? "openai-compatible",
        display_name: displayName.trim(),
        api_key: apiKey.trim(),
        base_url: baseUrl.trim() || null,
      });
      // 등록 직후 즉시 검증 결과 — 실패면 저장은 됐지만 endpoint 미도달.
      // 폼을 유지해 주소/키를 바로 고칠 수 있게 한다 (재저장 = upsert).
      if (res?.data?.validated === false) {
        setFormError(
          t("validationWarning", {
            error: res.data.validation_error ?? t("serverError"),
          }),
        );
        return;
      }
      await onSaved();
    } catch (err) {
      setFormError(
        t("saveFailed", {
          error: errorText(err, t("serverError")),
        }),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div ref={formRef}>
    <Card>
      <CardHeader className="flex items-center justify-between">
        <div>
          <CardTitle>{replacing ? pt("editKey", { name: selected?.display_name ?? providerId }) : t("addKey")}</CardTitle>
          {replacing && <p className="mt-1 text-xs text-muted">{pt("replaceNote")}</p>}
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("close")}
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </Button>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
          className="space-y-4"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-fg-2">
                {t("col.provider")}
              </span>
              <NativeSelect
                value={providerId}
                onChange={(e) => changeProvider(e.target.value)}
              >
                {providers.map((p) => (
                  <option key={p.provider_id} value={p.provider_id}>
                    {p.display_name} ({t(SDK_LABEL_KEY[p.sdk_type])})
                  </option>
                ))}
              </NativeSelect>
              {selected && (
                <span className="mt-1 block">
                  <ProviderSiteLink provider={selected} withLabel />
                </span>
              )}
              {selected?.help_text && (
                <span className="mt-1 block text-xs leading-relaxed text-muted">
                  {selected.help_text}
                </span>
              )}
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-fg-2">
                {t("col.name")}
              </span>
              <Input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={t("namePlaceholder")}
              />
            </label>
          </div>
          {isOAuthOnly ? (
            <OAuthConnect providerId={providerId} onConnected={onSaved} />
          ) : (
            <>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-fg-2">
                  {t("apiKeyLabel")}
                </span>
                <Input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-..."
                  className="font-mono"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-fg-2">
                  {t("baseUrlLabel")}
                </span>
                <Input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={selected?.default_base_url ?? "https://..."}
                  className="font-mono"
                />
              </label>
            </>
          )}

          {formError && <p className="text-xs text-danger">{formError}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("cancel")}
            </Button>
            {!isOAuthOnly && (
              <Button type="submit" disabled={saving}>
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                {t("save")}
              </Button>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
    </div>
  );
}

/* ── OAuth 디바이스 플로우 연결 (ChatGPT) ─────────────────── */
function OAuthConnect({
  providerId,
  onConnected,
}: {
  providerId: string;
  onConnected: () => void | Promise<void>;
}) {
  const t = useTranslations("apiKeys");
  const errorText = useErrorText();
  const [start, setStart] = useState<OAuthStartData | null>(null);
  const [starting, setStarting] = useState(false);
  const [connected, setConnected] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);

  async function handleStart() {
    setStarting(true);
    setOauthError(null);
    try {
      const res = await ApiClient.post<ApiSuccess<OAuthStartData>>(
        `/api/external-keys/${providerId}/oauth/start`,
        {},
      );
      if (!res?.data?.user_code) throw new Error(t("serverError"));
      setStart(res.data);
    } catch (e) {
      setOauthError(
        t("oauthFailed", {
          error: errorText(e, t("serverError")),
        }),
      );
    } finally {
      setStarting(false);
    }
  }

  // 승인 폴링 — start 후 interval_sec 간격으로 poll, complete 시 종료
  useEffect(() => {
    if (!start || connected) return;
    let cancelled = false;
    const intervalMs = Math.max(start.interval_sec, 1) * 1000;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const res = await ApiClient.post<
            ApiSuccess<{ status: "pending" | "complete" }>
          >(`/api/external-keys/${providerId}/oauth/poll`, {
            device_auth_id: start.device_auth_id,
            user_code: start.user_code,
          });
          if (cancelled) return;
          if (res?.data?.status === "complete") {
            setConnected(true);
            clearInterval(timer);
            await onConnected();
          }
        } catch (e) {
          if (cancelled) return;
          clearInterval(timer);
          setOauthError(
            t("oauthFailed", {
              error: errorText(e, t("serverError")),
            }),
          );
          setStart(null);
        }
      })();
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [start, connected, providerId, onConnected, t, errorText]);

  if (connected) {
    return (
      <p className="rounded-md border border-border bg-surface-2 px-3 py-2 text-sm text-fg">
        ✅ {t("oauthConnected")}
      </p>
    );
  }

  if (start) {
    return (
      <div className="space-y-3 rounded-md border border-border bg-surface-2 p-4">
        <p className="text-xs leading-relaxed text-muted">
          {t("oauthInstruction")}
        </p>
        <div>
          <span className="mb-1 block text-xs font-medium text-fg-2">
            {t("oauthCodeLabel")}
          </span>
          <code className="block select-all rounded-md border border-border-strong bg-surface px-3 py-2 text-center font-mono text-lg tracking-widest text-fg">
            {start.user_code}
          </code>
        </div>
        <a
          href={start.verification_url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline"
        >
          {t("oauthOpenPage")} ↗
        </a>
        <p className="flex items-center gap-2 text-xs text-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t("oauthWaiting")}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">{t("oauthHint")}</p>
      <Button type="button" onClick={() => void handleStart()} disabled={starting}>
        {starting ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <KeyRound className="h-4 w-4" />
        )}
        {t("oauthLogin")}
      </Button>
      {oauthError && <p className="text-xs text-danger">{oauthError}</p>}
    </div>
  );
}

/* ── 공급자 사이트 링크 (키 발급 페이지 > 홈페이지) ─────────── */
function ProviderSiteLink({
  provider,
  withLabel = false,
}: {
  provider: ProviderEntry;
  withLabel?: boolean;
}) {
  const pt = useTranslations("providerKeys");
  const href = provider.key_url || provider.homepage;
  if (!href) return null;
  const isOAuth =
    !!provider.auth_methods?.includes("oauth") &&
    !provider.auth_methods.includes("api_key");
  const label = isOAuth ? pt("signInPage") : provider.key_url ? pt("keyPage") : pt("homepage");
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={label}
      aria-label={`${provider.display_name} — ${label}`}
      className="inline-flex items-center gap-1 text-xs font-normal text-accent hover:underline"
      onClick={(e) => e.stopPropagation()}
    >
      {withLabel && label}
      <ExternalLink className="h-3.5 w-3.5" />
    </a>
  );
}

/* ── 연결 가능한 공급자 스트립 ────────────────────────────── */
function ProviderStrip({
  providers,
  activeId,
  onConnect,
}: {
  providers: ProviderEntry[];
  /** 폼이 열려 있는 공급자 — 칩에 선택 표시 */
  activeId: string | null;
  onConnect: (providerId: string) => void;
}) {
  const pt = useTranslations("providerKeys");
  return (
    <div>
      <p className="mb-2 text-xs text-muted">
        {pt("stripLabel")}
      </p>
      <ul className="flex flex-wrap gap-2">
        {providers.map((p) => {
          const connected = !!p.user_key;
          const isOAuth =
            !!p.auth_methods?.includes("oauth") && !p.auth_methods.includes("api_key");
          const active = p.provider_id === activeId;
          return (
            <li key={p.provider_id}>
              {/* Button size sm 스케일에 맞춘 조밀한 연결 칩 — h-8·text-xs·로고 16px */}
              <div
                className={`inline-flex h-8 items-center gap-2 rounded-md border px-3 ${
                  connected ? "border-accent/40 bg-accent/5" : "border-border bg-surface"
                } ${active ? "ring-2 ring-accent" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => onConnect(p.provider_id)}
                  aria-pressed={active}
                  title={connected ? pt("editKey", { name: p.display_name }) : isOAuth ? pt("connectOAuth") : pt("connect")}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-left"
                >
                  {p.logo && (
                    <Image src={p.logo} alt="" width={16} height={16} className="h-4 w-4 shrink-0" />
                  )}
                  <span className="text-xs font-medium text-fg">{p.display_name}</span>
                  {connected ? (
                    <Badge tone="success">{pt("connected")}</Badge>
                  ) : (
                    <span className="text-xs text-muted">
                      {isOAuth ? pt("connectOAuth") : pt("connect")}
                    </span>
                  )}
                </button>
                <ProviderSiteLink provider={p} />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
