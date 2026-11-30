"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Server, Boxes, Plus, Loader2, X, KeyRound, Pencil, Trash2, ClipboardCheck, AlertTriangle, Power, PowerOff, LogIn, LogOut, Zap, ZapOff } from "lucide-react";
import {
  Button,
  Badge,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Input,
  Table,
  Th,
  Td,
  useFocusTrap,
} from "@/components/ui/primitives";
import type { ApiSuccess as ApiEnvelope } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import { DeclaredExtensionBadges, ModelExposureBadge, ServerPermissionBadge, TransportNoticeBadge, parseExposure, type ModelExposureView } from "./server-status-badges";
import { parseDeclaredExtensions, type DeclaredExtensionView } from "../declared-extensions";
import { parseTransportNotice, type TransportNoticeView } from "../transport-notice";
import { cn } from "@/lib/utils";
import { McpInstancesPanel } from "@/addons/mcp-runtime/components/mcp-instances-panel";
import { useAppStore } from "@/lib/store";

/**
 * MCP 서버(커넥터) 관리 — 구 /mcp-servers 페이지 본문을 설정 '커넥터' 탭으로 흡수한 것
 * (2026-07-17 사이드바 2차 통폐합). 구 라우트 /mcp-servers 는 /settings?tab=connectors 로 redirect.
 * 카탈로그(/mcp-catalog)는 독립 라우트로 유지 — 상단 버튼으로 오간다.
 */

/* ── 타입 ────────────────────────────────────────────────── */
type Transport = "stdio" | "SSE" | "HTTP";
type ConnStatus = "connected" | "degraded" | "disconnected";

interface McpServer {
  id: string;
  name: string;
  /** 도구가 채팅 모델에 실리는 조건 — 연결 상태와 별개 (구 API 면 null) */
  exposure: ModelExposureView | null;
  /** 전송·엔드포인트 퇴역 안내(MCP-3) — 백엔드 플래그가 꺼져 있거나 해당 없으면 null */
  transportNotice: TransportNoticeView | null;
  /** 서버가 선언한 MCP 확장(MCP-5, 인식만) — 백엔드 플래그가 꺼져 있거나 선언이 없으면 빈 배열 */
  declaredExtensions: DeclaredExtensionView[];
  /** 이 서버를 설치한 확장 id — 단독 설치면 null */
  extensionId: string | null;
  transport: Transport;
  toolCount: number;
  status: ConnStatus;
  /** 사용 여부 — false 면 목록에 남되 "사용 안 함"으로 표시된다(삭제와 달리 되돌릴 수 있다) */
  enabled: boolean;
  /** 자동 연결 — true 면 로그인/채팅 시작/재시작 복구 때 서버가 알아서 띄운다. false 는 손으로 [연결] */
  autoSpawn: boolean;
  /** 전역(admin 등록) 서버 — 부팅 시 붙으므로 자동 연결 토글이 없다 */
  isGlobal: boolean;
  /** OAuth 토큰 보유 — 로그아웃 버튼 노출 기준 */
  oauthConnected: boolean;
  /** 연결 실패 원인 코드 — 없으면 실패한 적이 없거나 현재 연결됨 */
  errorCode: string | null;
  /** 원인 원문 (코드만으로 부족한 진단용 — tooltip) */
  errorDetail: string | null;
  lastChecked: string;
  /** 편집 가능한 env 키 목록 (값은 서버가 마스킹하므로 키만 다룬다) */
  envKeys: string[];
  /** 카탈로그로 설치한 서버면 템플릿 id — 미설정 선택 항목을 스키마에서 찾아 추가 입력으로 연다. */
  catalogTemplateId: string | null;
  /** 그중 암호화 저장된(민감) 키 — 입력 시 password 필드로 렌더 */
  secretKeys: string[];
  /** 민감하지 않은 키의 저장값(서버가 평문으로 준다) — 변경 모달에 채워 보여준다 */
  envValues: Record<string, string>;
  /** 소유자 — 삭제/이름변경 권한 판정용(백엔드 canDeleteServer 와 같은 기준: 소유자 + admin).
   *  global 서버는 null 이라 admin 만 지울 수 있다. */
  ownerId: string | null;
}

/* ── 백엔드 응답 타입 (GET /api/mcp/servers) ──────────────── */
interface ApiMcpServer {
  id: string;
  name: string;
  transport_type: "stdio" | "sse" | "streamable-http";
  connectionStatus?: string;
  toolCount?: number;
  lastPing?: string | null;
  /** 연결 실패 원인 — 그전엔 백엔드가 내려줘도 프론트가 버려서 화면에 원인이 없었다 */
  connectionError?: string | null;
  /** 사용 여부 — false 면 사용자가 "쓰지 않음"으로 치워둔 서버 */
  enabled?: boolean;
  /** 자동 연결 여부 — false 면 supervisor 가 띄우지 않아 재시작 뒤 수동 [연결]이 필요하다 */
  auto_spawn?: boolean;
  visibility?: "global" | "user_private" | "user_shared";
  /** 원격 서버에 OAuth 토큰이 저장돼 있는가 */
  oauthConnected?: boolean;
  /** 원인 코드(`auth_required` 등) — i18n 문구로 바꿔 보여준다 */
  connectionErrorCode?: string | null;
  /** 백엔드가 마스킹해서 내려주는 env — 암호화된 값은 "***" 로 치환돼 있다(원문 미노출). */
  env?: Record<string, string> | null;
  /** 소유자 id — global 카탈로그 서버는 null. 삭제 권한 판정에 쓴다. */
  user_id?: string | null;
  /** 카탈로그 설치 서버의 템플릿 id (임의 등록 서버는 null). */
  catalog_template_id?: string | null;
  /** 모델 노출 조건 (apps/api addons/mcp-runtime/model-exposure.ts) */
  modelExposure?: unknown;
  /** 설치한 확장 id — 단독 설치면 null */
  extension_id?: string | null;
  /** 전송·엔드포인트 퇴역 안내 (apps/api addons/mcp-runtime/transport-notices.ts) */
  transportNotice?: unknown;
  /** 선언 확장 (apps/api addons/mcp-runtime/extension-awareness.ts) */
  declaredExtensions?: unknown;
}

/** 카탈로그 템플릿의 env 스키마 — 설치 후 미설정 선택 항목을 찾는 데만 쓴다. */
interface ApiCatalogTemplate {
  id: string;
  env_schema?: {
    required?: string[];
    properties?: Record<string, { description?: string; secret?: boolean }>;
  };
}

interface CatalogEnvField {
  key: string;
  secret: boolean;
  description?: string;
}

const TRANSPORT_MAP: Record<ApiMcpServer["transport_type"], Transport> = {
  stdio: "stdio",
  sse: "SSE",
  "streamable-http": "HTTP",
};

function mapStatus(s?: string): ConnStatus {
  if (s === "connected") return "connected";
  if (s === "degraded") return "degraded";
  return "disconnected";
}

type Translator = (key: string, values?: Record<string, number>) => string;

function relativeTime(iso: string | null | undefined, t: Translator): string {
  if (!iso) return "—";
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "—";
  const diffSec = Math.round((Date.now() - time) / 1000);
  if (diffSec < 60) return t("justNow");
  if (diffSec < 3600) return t("minutesAgo", { count: Math.floor(diffSec / 60) });
  if (diffSec < 86400) return t("hoursAgo", { count: Math.floor(diffSec / 3600) });
  return t("daysAgo", { count: Math.floor(diffSec / 86400) });
}

function mapServer(s: ApiMcpServer, t: Translator): McpServer {
  return {
    id: s.id,
    name: s.name,
    exposure: parseExposure(s.modelExposure),
    transportNotice: parseTransportNotice(s.transportNotice),
    declaredExtensions: parseDeclaredExtensions(s.declaredExtensions),
    extensionId: s.extension_id ?? null,
    transport: TRANSPORT_MAP[s.transport_type] ?? "stdio",
    toolCount: s.toolCount ?? 0,
    status: mapStatus(s.connectionStatus),
    enabled: s.enabled !== false,
    autoSpawn: s.auto_spawn === true,
    isGlobal: s.visibility === "global",
    oauthConnected: s.oauthConnected === true,
    errorCode: s.connectionStatus === "connected" ? null : (s.connectionErrorCode ?? null),
    errorDetail: s.connectionStatus === "connected" ? null : (s.connectionError ?? null),
    lastChecked: relativeTime(s.lastPing, t),
    envKeys: Object.keys(s.env ?? {}),
    catalogTemplateId: s.catalog_template_id ?? null,
    secretKeys: Object.entries(s.env ?? {})
      .filter(([, v]) => v === "***")
      .map(([k]) => k),
    envValues: Object.fromEntries(Object.entries(s.env ?? {}).filter(([, v]) => v !== "***")),
    ownerId: s.user_id ?? null,
  };
}

/* ── 자격증명(env) 변경 모달 ────────────────────────────────── */
/* ── 이름 변경 모달 ─────────────────────────────────────────
 * 서버 이름은 도구 네임스페이스(name::tool)라, 같은 카탈로그 템플릿을 여러 접속처에
 * 설치했을 때 서로 구분하는 유일한 수단이다. 설치 후에도 바꿀 수 있어야 한다.
 * 변경 후에는 respawn 이 필요하다(네임스페이스가 spawn 시점에 굳는다).
 */
function RenameModal({
  server,
  onClose,
  onSuccess,
}: {
  server: McpServer | null;
  onClose: () => void;
  onSuccess: (notice: string) => void;
}) {
  const t = useTranslations("mcpServers");
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setName(server?.name ?? ""); setError(null); }, [server]);
  const trapRef = useFocusTrap<HTMLDivElement>(!!server, onClose);
  if (!server) return null;

  const valid = /^[A-Za-z0-9_-]+$/.test(name);

  async function submit(ev: React.SubmitEvent<HTMLFormElement>) {
    ev.preventDefault();
    if (!server) return;
    setSubmitting(true);
    setError(null);
    try {
      await ApiClient.patch(`/api/mcp/servers/${server.id}`, { name });
      onSuccess(t("renameDone", { name }));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("renameError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div ref={trapRef} role="dialog" aria-modal="true" tabIndex={-1} className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl outline-none">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-fg">{t("renameTitle")}</h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg">
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-fg-2">{t("renameLabel")}</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              pattern="[A-Za-z0-9_-]+"
              required
              className="bg-app font-mono"
            />
            <p className="mt-1 text-xs text-muted">{t("renameHint")}</p>
          </div>
          {error && <p className="rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>{t("cancel")}</Button>
            <Button type="submit" size="sm" disabled={submitting || !valid || name === server.name}>
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t("save")}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ── 삭제 확인 모달 ─────────────────────────────────────────
 * 연결해제(disconnect)와 다르다: disconnect 는 런타임 연결만 끊고 등록은 남기지만,
 * 삭제는 등록 자체를 지운다(DELETE /api/mcp/servers/:id). 백엔드가 유저풀에 spawn 된
 * 샌드박스 컨테이너까지 정리하므로, 여기서는 확인만 받고 목록을 다시 읽으면 된다.
 * 되돌릴 수 없고 저장된 자격증명(env)도 함께 사라지므로 확인을 한 번 거친다.
 */
function DeleteServerModal({
  server,
  onClose,
  onSuccess,
}: {
  server: McpServer | null;
  onClose: () => void;
  onSuccess: (notice: string) => void;
}) {
  const t = useTranslations("mcpServers");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setError(null); }, [server?.id]);
  const trapRef = useFocusTrap<HTMLDivElement>(!!server, onClose);
  if (!server) return null;

  async function handleDelete() {
    if (!server) return;
    setSubmitting(true);
    setError(null);
    try {
      await ApiClient.del(`/api/mcp/servers/${server.id}`);
      onSuccess(t("deleteDone", { name: server.name }));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("deleteError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div ref={trapRef} role="dialog" aria-modal="true" tabIndex={-1} className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl outline-none">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-fg">{t("deleteTitle")}</h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mb-1 text-sm text-fg-2">{t("deleteConfirm")}</p>
        <p className="mb-3 font-mono text-sm font-medium text-fg">{server.name}</p>
        <p className="mb-4 rounded-md bg-surface-2 px-3 py-2 text-xs text-fg-2">{t("deleteHint")}</p>
        {error && <p className="mb-3 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={submitting}>
            {t("cancel")}
          </Button>
          <Button variant="danger" size="sm" onClick={() => void handleDelete()} disabled={submitting}>
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t("delete")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function EnvEditModal({
  server,
  onClose,
  onSuccess,
}: {
  server: McpServer | null;
  onClose: () => void;
  onSuccess: (respawnRequired: boolean) => void;
}) {
  const t = useTranslations("mcpServers");
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 카탈로그 스키마에는 있는데 이 서버에 아직 값이 없는 선택 항목(설치 때 비워둔 것). */
  const [extraFields, setExtraFields] = useState<CatalogEnvField[]>([]);

  // 서버가 바뀌면 입력값 초기화 — 이전 서버에 입력하던 값이 남아 다른 서버로
  // 전송되는 사고를 막는다.
  useEffect(() => {
    setValues(server?.envValues ?? {});
    setError(null);
    setExtraFields([]);
    const templateId = server?.catalogTemplateId;
    if (!templateId) return;
    let cancelled = false;
    // 설치 때 비워둔 선택 항목(Slack 채널 제한·CircleCI 베이스 URL 등)을 나중에 채울 수 있게
    // 템플릿 스키마에서 미설정 키만 추가 입력으로 연다. 실패는 조용히 무시(기존 키 편집은 그대로 된다).
    void (async () => {
      try {
        const res = await ApiClient.get<ApiEnvelope<{ templates: ApiCatalogTemplate[] }>>("/api/mcp/catalog");
        if (cancelled) return;
        const tpl = res?.data?.templates?.find((x) => x.id === templateId);
        const props = tpl?.env_schema?.properties ?? {};
        const known = new Set(server?.envKeys ?? []);
        setExtraFields(
          Object.entries(props)
            .filter(([key]) => !known.has(key))
            .map(([key, meta]) => ({ key, secret: meta?.secret === true, description: meta?.description })),
        );
      } catch {
        /* 카탈로그 조회 실패는 무시 — 기존 키 편집 경로는 영향 없음 */
      }
    })();
    return () => { cancelled = true; };
  }, [server?.id, server?.catalogTemplateId, server?.envKeys, server?.envValues]);

  const trapRef = useFocusTrap<HTMLDivElement>(!!server, onClose);
  if (!server) return null;

  // 바뀐 값만 전송한다(부분 갱신). 빈 칸 = 기존 값 유지, 저장값을 채워 둔 칸은 그대로면 보내지 않는다.
  const filled = Object.entries(values).filter(
    ([k, v]) => v.trim().length > 0 && v !== server.envValues[k],
  );

  async function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!server || filled.length === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await ApiClient.patch<ApiEnvelope<{ respawnRequired: boolean }>>(
        `/api/mcp/servers/${server.id}/env`,
        { env: Object.fromEntries(filled) },
      );
      onClose();
      onSuccess(res?.data?.respawnRequired ?? false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("envUpdateError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div ref={trapRef} role="dialog" aria-modal="true" tabIndex={-1} className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-xl border border-border bg-surface p-6 shadow-xl outline-none">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-base font-semibold text-fg">{t("envEditTitle")}</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mb-4 text-xs text-muted">{server.name}</p>
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <p className="rounded-md bg-surface-2 px-3 py-2 text-xs text-fg-2">
            {t("envEditHint")}
          </p>
          {server.envKeys.map((key) => {
            const isSecret = server.secretKeys.includes(key);
            return (
              <div key={key}>
                <label className="mb-1 block font-mono text-xs font-medium text-fg-2">
                  {key}
                  {isSecret && (
                    <span className="ml-2 font-sans text-xs text-faint">
                      {t("envSecretHint")}
                    </span>
                  )}
                </label>
                <Input
                  type={isSecret ? "password" : "text"}
                  autoComplete="off"
                  value={values[key] ?? ""}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [key]: e.target.value }))
                  }
                  placeholder={t("envUnchangedPlaceholder")}
                  className="bg-app"
                />
              </div>
            );
          })}
          {extraFields.map((f) => (
            <div key={f.key}>
              <label className="mb-1 block font-mono text-xs font-medium text-fg-2">
                {f.key}
                <span className="ml-2 font-sans text-xs text-muted">{t("envOptionalTag")}</span>
              </label>
              <Input
                type={f.secret ? "password" : "text"}
                autoComplete="off"
                value={values[f.key] ?? ""}
                onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                placeholder={f.description || t("envUnchangedPlaceholder")}
                className="bg-app"
              />
            </div>
          ))}
          {error && <p className="text-xs text-danger">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={submitting || filled.length === 0}>
              {submitting && <Loader2 className="h-3 w-3 animate-spin" />}
              {t("envSave")}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ── Git URL 등록 모달 ──────────────────────────────────────── */
function GitImportModal({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const t = useTranslations("mcpServers");
  const [gitUrl, setGitUrl] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trapRef = useFocusTrap<HTMLDivElement>(open, onClose);
  if (!open) return null;

  async function handleSubmit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await ApiClient.post("/api/mcp/servers/import-from-git", {
        gitUrl,
        ...(accessToken ? { accessToken } : {}),
      });
      setGitUrl("");
      setAccessToken("");
      onClose();
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("importError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div ref={trapRef} role="dialog" aria-modal="true" tabIndex={-1} className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-xl outline-none">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-fg">{t("importTitle")}</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-fg-2">
              Git URL <span className="text-danger">*</span>
            </label>
            <Input
              type="url"
              required
              value={gitUrl}
              onChange={(e) => setGitUrl(e.target.value)}
              placeholder="https://github.com/org/repo"
              className="bg-app"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-fg-2">
              {t("accessTokenLabel")}
            </label>
            <Input
              type="password"
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              placeholder="ghp_xxxx"
              className="bg-app"
            />
          </div>
          {error && (
            <p className="rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={submitting || !gitUrl}>
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t("register")}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

const STATUS_META: Record<
  ConnStatus,
  { labelKey: string; tone: "success" | "warn" | "danger" }
> = {
  connected: { labelKey: "status.connected", tone: "success" },
  degraded: { labelKey: "status.degraded", tone: "warn" },
  disconnected: { labelKey: "status.disconnected", tone: "danger" },
};

const TRANSPORT_TONE: Record<Transport, "accent" | "neutral"> = {
  stdio: "neutral",
  SSE: "accent",
  HTTP: "accent",
};

/** Draft(승인 대기) 탭은 `/approvals` 로 이관됨 — 아래 주석 참고 (2026-08-25). */
type TabId = "servers" | "instances";

export function ConnectorsSection() {
  const t = useTranslations("mcpServers");
  const router = useRouter();
  const [tab, setTab] = useState<TabId>("servers");
  const [modalOpen, setModalOpen] = useState(false);
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  /** 확장 id → 권한 상태 — 확장이 설치한 서버의 "권한 승인됨" 배지용. 조회 실패면 비어 있다(배지 생략) */
  const [extPermissions, setExtPermissions] = useState<Record<string, string | null>>({});
  const [actionLoading, setActionLoading] = useState<Record<string, boolean>>({});
  const [envEditTarget, setEnvEditTarget] = useState<McpServer | null>(null);
  const [renameTarget, setRenameTarget] = useState<McpServer | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<McpServer | null>(null);
  const [envNotice, setEnvNotice] = useState<string | null>(null);
  // OAuth 콜백 착지 — 결과를 알리고 목록을 다시 읽는다(토큰이 생겨 연결됐을 수 있다)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("mcpOauth");
    if (!result) return;
    const server = params.get("server") ?? "";
    setEnvNotice(result === "ok" ? t("oauthOk", { server } as never) : t("oauthFailed", { server, reason: params.get("reason") ?? "" } as never));
    params.delete("mcpOauth"); params.delete("server"); params.delete("reason");
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 삭제 권한은 백엔드 canDeleteServer 와 같은 기준(소유자 + admin)으로 클라이언트에서도 판정한다.
  // 게이팅이 없으면 모두에게 보이는 global 서버에 삭제 버튼이 떠서 누를 때마다 403 이 난다.
  const currentUser = useAppStore((st) => st.auth.currentUser);
  const canDelete = (s: McpServer) =>
    currentUser != null && (currentUser.role === "admin" || s.ownerId === currentUser.id);

  // env 교체 성공 — 백엔드가 기존 컨테이너를 정리했으므로(stale env 방지) 재연결 안내.
  function handleEnvUpdated(respawnRequired: boolean) {
    setEnvNotice(respawnRequired ? t("envSavedRespawn") : t("envSaved"));
    if (respawnRequired) {
      setServers((prev) =>
        prev.map((s) => (s.id === envEditTarget?.id ? { ...s, status: "disconnected" } : s)),
      );
    }
  }

  async function handleConnect(id: string) {
    setActionLoading((prev) => ({ ...prev, [id]: true }));
    try {
      await ApiClient.post<ApiEnvelope<{ status: string }>>(`/api/mcp/servers/${id}/connect`, {});
      setServers((prev) =>
        prev.map((s) => (s.id === id ? { ...s, status: "connected" } : s)),
      );
    } catch {
      /* 실패 시 현상 유지 */
    } finally {
      setActionLoading((prev) => ({ ...prev, [id]: false }));
    }
  }

  async function handleDisconnect(id: string) {
    setActionLoading((prev) => ({ ...prev, [id]: true }));
    try {
      await ApiClient.post<ApiEnvelope<{ disconnected: boolean }>>(`/api/mcp/servers/${id}/disconnect`, {});
      setServers((prev) =>
        prev.map((s) => (s.id === id ? { ...s, status: "disconnected" } : s)),
      );
    } catch {
      /* 실패 시 현상 유지 */
    } finally {
      setActionLoading((prev) => ({ ...prev, [id]: false }));
    }
  }

  /**
   * 원격 MCP OAuth 로그인 — 백엔드가 인가 URL 을 만들어 주면 브라우저를 그리로 보낸다.
   * 콜백이 끝나면 커넥터 탭으로 돌아오며 ?mcpOauth=ok|error 로 결과를 알린다.
   */
  async function handleOAuthLogin(id: string) {
    setActionLoading((prev) => ({ ...prev, [id]: true }));
    try {
      const r = await ApiClient.post<ApiEnvelope<{ authorized: boolean; authorizationUrl: string | null }>>(
        `/api/mcp/servers/${id}/oauth/start`, {});
      if (r.data?.authorizationUrl) {
        window.location.assign(r.data.authorizationUrl);
        return; // 페이지를 떠난다 — 로딩 상태는 그대로 두어 중복 클릭을 막는다
      }
      // 이미 유효한 토큰이 있어 갱신만 됐다 → 바로 연결
      await handleConnect(id);
    } catch (e) {
      alert(t("oauthStartFailed", { error: e instanceof Error ? e.message : "" } as never));
    } finally {
      setActionLoading((prev) => ({ ...prev, [id]: false }));
    }
  }

  async function handleOAuthLogout(id: string) {
    setActionLoading((prev) => ({ ...prev, [id]: true }));
    try {
      await ApiClient.del(`/api/mcp/servers/${id}/oauth`);
      setServers((prev) => prev.map((s) => (s.id === id ? { ...s, oauthConnected: false, status: "disconnected", toolCount: 0 } : s)));
    } catch (e) {
      alert(t("oauthStartFailed", { error: e instanceof Error ? e.message : "" } as never));
    } finally {
      setActionLoading((prev) => ({ ...prev, [id]: false }));
    }
  }

  /**
   * 사용 여부 토글 — 끄면 목록에 남되 "사용 안 함"으로 표시되고 살아있는 연결도 정리된다.
   * 삭제와 달리 되돌릴 수 있어, 연결이 구조적으로 불가능한 서버를 치우는 데 쓴다.
   */
  async function handleToggleEnabled(id: string, next: boolean) {
    setActionLoading((prev) => ({ ...prev, [id]: true }));
    try {
      await ApiClient.patch<ApiEnvelope<{ enabled: boolean }>>(
        `/api/mcp/servers/${id}/enabled`,
        { enabled: next },
      );
      setServers((prev) =>
        prev.map((s) =>
          s.id === id
            ? { ...s, enabled: next, status: next ? s.status : "disconnected", toolCount: next ? s.toolCount : 0 }
            : s,
        ),
      );
    } catch (e) {
      alert(t("toggleFailed", { error: e instanceof Error ? e.message : "" } as never));
    } finally {
      setActionLoading((prev) => ({ ...prev, [id]: false }));
    }
  }

  /**
   * 자동 연결 토글 — 켜면 서버가 즉시 spawn 을 시도하고 `spawned` 로 결과를 알려준다
   * (handleConnect 와 같은 낙관적 갱신; 실패 원인은 다음 목록 조회의 connectionError 로 보인다).
   */
  async function handleToggleAutoSpawn(id: string, next: boolean) {
    setActionLoading((prev) => ({ ...prev, [id]: true }));
    try {
      const res = await ApiClient.patch<ApiEnvelope<{ auto_spawn: boolean; spawned: boolean }>>(
        `/api/mcp/servers/${id}/auto-spawn`,
        { auto_spawn: next },
      );
      const spawned = res?.data?.spawned === true;
      setServers((prev) =>
        prev.map((s) => (s.id === id ? { ...s, autoSpawn: next, status: spawned ? "connected" : s.status } : s)),
      );
    } catch (e) {
      alert(t("toggleFailed", { error: e instanceof Error ? e.message : "" } as never));
    } finally {
      setActionLoading((prev) => ({ ...prev, [id]: false }));
    }
  }

  /** 이름 변경·삭제 등 목록을 다시 읽어야 하는 동작을 위한 재조회.
   *  실패해도 화면을 비우지 않는다 — 목업 폴백은 두지 않는다(PR #634 이후 금지 패턴). */
  async function loadServers() {
    try {
      const res = await ApiClient.get<ApiEnvelope<{ servers: ApiMcpServer[] }>>(
        "/api/mcp/servers",
      );
      setServers((res?.data?.servers ?? []).map((s) => mapServer(s, t)));
    } catch {
      // 401·네트워크 실패 등 → 기존 목록 유지
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await ApiClient.get<ApiEnvelope<{ servers: ApiMcpServer[] }>>(
          "/api/mcp/servers",
        );
        if (cancelled) return;
        const list = res?.data?.servers ?? [];
        setServers(list.map((s) => mapServer(s, t)));
        if (list.some((s) => s.extension_id)) {
          ApiClient.get<ApiEnvelope<{ extensions: Array<{ id: string; permission_state?: string | null }> }>>(
            "/api/users/me/extensions",
          )
            .then((r) => {
              if (cancelled) return;
              setExtPermissions(Object.fromEntries((r?.data?.extensions ?? []).map((e) => [e.id, e.permission_state ?? null])));
            })
            .catch(() => { /* 권한 배지만 생략 — 목록은 그대로 */ });
        }
      } catch {
        // 401·네트워크 실패 등 → 빈 목록 (그전엔 하드코딩 목업 5종이 실렌더됐다)
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Card>
      <GitImportModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSuccess={() => {
          // 설치분은 draft 로 들어가며 승인해야 연결된다 — 단일 승인 창구로 보낸다
          router.push("/approvals");
        }}
      />
      <RenameModal
        server={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSuccess={(notice) => { setEnvNotice(notice); void loadServers(); }}
      />
      <EnvEditModal
        server={envEditTarget}
        onClose={() => setEnvEditTarget(null)}
        onSuccess={handleEnvUpdated}
      />
      <DeleteServerModal
        server={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onSuccess={(notice) => { setEnvNotice(notice); void loadServers(); }}
      />
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>{t("title")}</CardTitle>
          <p className="mt-0.5 text-xs text-muted">{t("description")}</p>
        </div>
        <div className="flex items-center gap-2">
          {/* 구 Draft 탭 자리 — 승인은 /approvals 한 곳으로 모았다 (2026-08-25) */}
          <Button variant="outline" size="sm" onClick={() => router.push("/approvals")}>
            <ClipboardCheck className="h-4 w-4" />
            {t("pendingApprovals")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => router.push("/mcp-catalog")}>
            <Boxes className="h-4 w-4" />
            {t("catalog")}
          </Button>
          <Button size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="h-4 w-4" />
            {t("addServer")}
          </Button>
        </div>
      </CardHeader>

      <CardContent>
        {envNotice && (
          <div className="mb-4 flex items-start justify-between gap-3 rounded-md border border-border bg-surface-2 px-3 py-2 text-xs text-fg-2">
            <span>{envNotice}</span>
            <button
              type="button"
              onClick={() => setEnvNotice(null)}
              className="rounded p-0.5 text-muted hover:text-fg"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
        {/* 탭 */}
        <div className="mb-4 inline-flex rounded-pill border border-border bg-surface-2 p-1">
          {(["servers", "instances"] as TabId[]).map((tabId) => (
            <button
              key={tabId}
              type="button"
              onClick={() => setTab(tabId)}
              className={cn(
                "rounded-pill px-4 py-1.5 text-xs font-medium transition",
                tab === tabId
                  ? "bg-surface text-fg shadow-1"
                  : "text-muted hover:text-fg",
              )}
            >
              {tabId === "servers" ? t("tabServers") : t("tabInstances")}
            </button>
          ))}
        </div>

        {/* 서버 목록 탭 */}
        {tab === "servers" && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <thead>
              {/* 열 폭이 모자라면 헤더 글자가 세로로 꺾이던 것 — 줄바꿈 대신 Table 의 가로 스크롤에 맡긴다 */}
              <tr className="whitespace-nowrap">
                <Th>{t("colName")}</Th>
                <Th>{t("colType")}</Th>
                <Th className="text-right">{t("colToolCount")}</Th>
                <Th>{t("colStatus")}</Th>
                {/* 지연(latency) 열은 제거 — 백엔드가 수치를 제공하지 않아 항상 "—" 였고 폭만 차지했다 */}
                <Th>{t("colLastChecked")}</Th>
                <Th>{t("colAction")}</Th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <Td colSpan={6}>
                    <div className="py-12 text-center text-muted">{t("loading")}</div>
                  </Td>
                </tr>
              ) : servers.length === 0 ? (
                <tr>
                  <Td colSpan={6}>
                    <div className="py-12 text-center text-muted">
                      {t("emptyServers")}
                    </div>
                  </Td>
                </tr>
              ) : (
                servers.map((s) => {
                  const meta = STATUS_META[s.status];
                  const isActing = actionLoading[s.id] ?? false;
                  return (
                    <tr key={s.id} className="transition hover:bg-surface-2">
                      <Td>
                        <div className="flex items-center gap-2">
                          <Server className="h-4 w-4 text-faint" />
                          <span className="font-medium text-fg">{s.name}</span>
                        </div>
                      </Td>
                      <Td className="whitespace-nowrap">
                        <Badge tone={TRANSPORT_TONE[s.transport]}>
                          <span className="font-mono">{s.transport}</span>
                        </Badge>
                      </Td>
                      <Td className="whitespace-nowrap text-right font-mono text-fg">
                        {s.toolCount}
                      </Td>
                      <Td className="min-w-[13rem]">
                        {/* 사용 안 함이 연결 상태보다 우선 — 안 쓰기로 한 서버에 "연결 안 됨"만
                            보이면 고장난 것처럼 읽힌다. 자동 연결을 끈 채 실패한 적 없는 서버도
                            같은 이유로 "대기 중"(중립) — 시작을 안 한 것이지 끊긴 게 아니다 */}
                        {(() => {
                          const idle = s.enabled && !s.autoSpawn && !s.isGlobal
                            && s.status === "disconnected" && !s.errorCode;
                          return (
                            <Badge tone={s.enabled && !idle ? meta.tone : "neutral"}>
                              {!s.enabled ? t("disabledLabel") : idle ? t("idleLabel") : t(meta.labelKey)}
                            </Badge>
                          );
                        })()}
                        {/* 연결과 별개인 상태: 모델에 실리는 조건 · 확장 설치분의 권한 승인 상태 */}
                        {(s.exposure || s.transportNotice || s.declaredExtensions.length > 0 || (s.extensionId && s.extensionId in extPermissions)) && (
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            <ModelExposureBadge exposure={s.exposure} />
                            <TransportNoticeBadge notice={s.transportNotice} />
                            <DeclaredExtensionBadges extensions={s.declaredExtensions} />
                            {s.extensionId && <ServerPermissionBadge permissionState={extPermissions[s.extensionId]} />}
                          </div>
                        )}
                        {/* 실패 원인 — 없으면 아무것도 그리지 않는다(정상 서버에 잡음 금지) */}
                        {s.enabled && s.errorCode && (
                          <div
                            className="mt-1 flex items-start gap-1 text-xs text-warn"
                            title={s.errorDetail ?? undefined}
                          >
                            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                            <span>
                              {t(`connectError.${s.errorCode}`)}
                              {/* 터치 기기는 hover 가 없다 — 원인을 본문에 보인다. 로그인 안내는 문구로 충분 */}
                              {s.errorDetail && s.errorCode !== "auth_required" && (
                                <span className="mt-0.5 block max-w-md whitespace-normal break-all font-mono text-[11px] text-muted">{s.errorDetail}</span>
                              )}
                            </span>
                            {s.errorCode === "auth_required" && (
                              <button
                                type="button"
                                disabled={isActing}
                                onClick={() => void handleOAuthLogin(s.id)}
                                className="ml-1 inline-flex items-center gap-1 whitespace-nowrap font-medium text-accent hover:underline disabled:opacity-50"
                              >
                                <LogIn className="h-3 w-3" />{t("oauthLogin")}
                              </button>
                            )}
                          </div>
                        )}
                      </Td>
                      <Td className="whitespace-nowrap text-faint">{s.lastChecked}</Td>
                      <Td className="whitespace-nowrap">
                        {/* 보조 동작은 아이콘 버튼(icon-sm)으로 접어 한 줄에 담고, 상태 주동작(연결/해제)만
                            라벨 버튼으로 남긴다 — 폭이 모자라면 Table 의 가로 스크롤에 맡긴다(줄바꿈 없음) */}
                        <div className="flex items-center gap-1">
                          <Button
                            variant="outline"
                            size="icon-sm"
                            onClick={() => setRenameTarget(s)}
                            aria-label={t("renameTitle")}
                            title={t("renameTitle")}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="outline"
                            size="icon-sm"
                            disabled={isActing}
                            onClick={() => void handleToggleEnabled(s.id, !s.enabled)}
                            aria-label={s.enabled ? t("disable") : t("enable")}
                            title={s.enabled ? t("disableTitle") : t("enableTitle")}
                          >
                            {s.enabled ? <PowerOff className="h-4 w-4" /> : <Power className="h-4 w-4" />}
                          </Button>
                          {/* 전역 서버는 부팅 시 registry 가 띄우므로 이 축이 없다 */}
                          {!s.isGlobal && (
                            <Button
                              variant="outline"
                              size="icon-sm"
                              disabled={isActing || !s.enabled}
                              onClick={() => void handleToggleAutoSpawn(s.id, !s.autoSpawn)}
                              aria-label={s.autoSpawn ? t("autoSpawnOn") : t("autoSpawnOff")}
                              title={s.autoSpawn ? t("autoSpawnOffTitle") : t("autoSpawnOnTitle")}
                            >
                              {s.autoSpawn ? <Zap className="h-4 w-4" /> : <ZapOff className="h-4 w-4" />}
                            </Button>
                          )}
                          {s.oauthConnected && (
                            <Button
                              variant="outline"
                              size="icon-sm"
                              disabled={isActing}
                              onClick={() => void handleOAuthLogout(s.id)}
                              aria-label={t("oauthLogout")}
                              title={t("oauthLogoutTitle")}
                            >
                              <LogOut className="h-4 w-4" />
                            </Button>
                          )}
                          {s.envKeys.length > 0 && (
                            <Button
                              variant="outline"
                              size="icon-sm"
                              onClick={() => setEnvEditTarget(s)}
                              aria-label={t("envEdit")}
                              title={t("envEditTitle")}
                            >
                              <KeyRound className="h-4 w-4" />
                            </Button>
                          )}
                          {s.status === "connected" ? (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={isActing}
                              onClick={() => handleDisconnect(s.id)}
                            >
                              {isActing && <Loader2 className="h-3 w-3 animate-spin" />}
                              {t("disconnect")}
                            </Button>
                          ) : s.status === "degraded" ? (
                            <>
                              <Button
                                size="sm"
                                disabled={isActing}
                                onClick={() => handleConnect(s.id)}
                              >
                                {isActing && <Loader2 className="h-3 w-3 animate-spin" />}
                                {t("reconnect")}
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={isActing}
                                onClick={() => handleDisconnect(s.id)}
                              >
                                {t("disconnect")}
                              </Button>
                            </>
                          ) : (
                            <Button
                              size="sm"
                              disabled={isActing}
                              onClick={() => handleConnect(s.id)}
                            >
                              {isActing && <Loader2 className="h-3 w-3 animate-spin" />}
                              {t("connect")}
                            </Button>
                          )}
                          {/* 삭제는 연결 상태와 무관하게 노출 — 연결이 끊긴 서버야말로
                              지우고 싶은 대상이다. 되돌릴 수 없어 확인 모달을 거친다. */}
                          {canDelete(s) && (
                            <Button
                              variant="outline"
                              size="icon-sm"
                              disabled={isActing}
                              onClick={() => setDeleteTarget(s)}
                              aria-label={t("deleteTitle")}
                              title={t("deleteTitle")}
                              className="text-danger hover:bg-danger-soft"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </Td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </Table>
        </div>
        )}

        {/* 인스턴스 상태 탭 — 프로세스 lifecycle(시작·중지·pid 헬스체크) */}
        {tab === "instances" && (
          <McpInstancesPanel servers={servers.map((s) => ({ id: s.id, name: s.name }))} />
        )}
      </CardContent>
    </Card>
  );
}
