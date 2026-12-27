"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Boxes, Download } from "lucide-react";
import {
  Button,
  Badge,
  CardHeader,
  CardTitle,
  Dialog,
  Card,
  CardContent,
} from "@/components/ui/primitives";
import { RetryButton } from "@/components/ui/retry-button";
import type { ApiSuccess as ApiEnvelope } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import { matchesExtensionSearch } from "@/lib/extensions-workspace";
import type { ExtensionWorkspacePanelProps } from "../../types";
import { DeclaredExtensionBadges, TransportNoticeBadge } from "../components/server-status-badges";

import {
  installTarget,
  hasMissingRequired,
  mapTemplate,
  type ApiCatalogTemplate,
  type CatalogEntry,
} from "./mcp-catalog-fields";

interface InstalledInstance {
  name: string;
  catalog_template_id?: string | null;
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

export function McpCatalogPanel({ query, itemId, refreshKey, onInstall }: ExtensionWorkspacePanelProps) {
  const t = useTranslations("mcpCatalog");
  const workspaceText = useTranslations("extensionWorkspace");
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  // 확인 창은 선택한 템플릿의 입력값만 보유한다.
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  // 접속 값(env)은 공통 설치 검토에서 입력한다.
  const [argDraft, setArgDraft] = useState<Record<string, string>>({});
  // 설치 이름 — 같은 템플릿을 여러 접속처에 설치할 수 있으므로 인스턴스마다 이름을 받는다.
  const [nameDraft, setNameDraft] = useState("");
  // 이미 설치된 인스턴스 이름 — 기본 이름 제안 시 충돌 회피에 쓴다.
  const [instances, setInstances] = useState<InstalledInstance[]>([]);

  useEffect(() => {
    const request = new AbortController();
    void ApiClient.get<ApiEnvelope<{ servers: InstalledInstance[] }>>("/api/mcp/servers", { signal: request.signal })
      .then((response) => {
        if (!request.signal.aborted) setInstances(response.data?.servers ?? []);
      })
      .catch(() => { /* 이름 제안에 기존 인스턴스를 쓸 수 없으면 기본값으로 시작한다 */ });
    return () => request.abort();
  }, [refreshKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    (async () => {
      try {
        const res = await ApiClient.get<
          ApiEnvelope<{ templates: ApiCatalogTemplate[] }>
        >("/api/mcp/catalog");
        if (cancelled) return;
        const list = res?.data?.templates ?? [];
        setEntries(list.map(mapTemplate));
      } catch {
        if (!cancelled) setLoadFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [catalogAttempt]);

  /**
   * 이미 쓰고 있는 이름을 피해 기본 이름을 제안한다 — 같은 템플릿을 두 번째로 설치할 때
   * `mcp-postgres-2` 처럼. 이름은 (user_id, name) 유니크라 충돌하면 서버가 409 를 낸다.
   */
  function suggestName(e: CatalogEntry): string {
    const base = e.id.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 80) || "mcp-server";
    const used = new Set(instances.map((instance) => instance.name));
    if (!used.has(base)) return base;
    for (let i = 2; i < 100; i += 1) {
      if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
    }
    return base;
  }

  // 설치 시작: 이름(필수) + 자격증명(있으면)을 받는 인라인 폼을 연다.
  // 종전에는 env 가 없으면 곧장 설치하면서 이름을 템플릿 id 로 고정해, 같은 템플릿을
  // 두 번 설치할 수 없었다(두 번째가 유니크 제약에 걸림).
  function beginInstall(e: CatalogEntry) {
    setConfiguringId(e.id);
    setNameDraft(suggestName(e));
    setArgDraft(Object.fromEntries(e.argFields.map((f) => [f.key, ""])));
  }

  function closeInstall() {
    setConfiguringId(null);
    setArgDraft({});
    setNameDraft("");
  }

  const filtered = useMemo(() => {
    const installed = new Set(instances.map((instance) => instance.catalog_template_id));
    return entries
      .filter((entry) => itemId ? entry.id === itemId : matchesExtensionSearch(query, entry.name, entry.provider, entry.description))
      .map((entry) => ({ ...entry, installed: installed.has(entry.id) }));
  }, [entries, instances, itemId, query]);

  return (
    <Card>
      <CardHeader><CardTitle>{t("pageTitle")}</CardTitle></CardHeader>
      <CardContent>
        {loading ? (
          <Card className="p-12 text-center text-muted">{t("loading")}</Card>
        ) : loadFailed ? (
          <p role="alert" className="text-sm text-danger">
            {workspaceText("loadFailed")}{" "}
            <RetryButton plain className="underline" onClick={() => setCatalogAttempt((attempt) => attempt + 1)}>{workspaceText("retry")}</RetryButton>
          </p>
        ) : filtered.length === 0 ? (
          <Card className="p-12 text-center text-muted">
            {itemId ? workspaceText("itemMissing") : query ? workspaceText("noMatches") : t("emptyState")}
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((e) => (
              <Card key={e.id} className="flex flex-col">
                <CardContent className="flex flex-1 flex-col gap-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-9 w-9 items-center justify-center rounded-md bg-surface-2 text-accent">
                        <Boxes className="h-5 w-5" />
                      </span>
                      <div>
                        <h3 className="text-sm font-semibold text-fg">
                          {e.name}
                        </h3>
                      </div>
                    </div>
                    {/* shrink-0 — 긴 이름 옆에서 배지가 눌려 글자가 세로로 꺾였다(390px "서/버") */}
                    <Badge tone={e.kind === "skill" ? "accent" : "neutral"} className="shrink-0">
                      {e.kind === "skill" ? t("kindSkill") : t("kindServer")}
                    </Badge>
                  </div>

                  <p className="flex-1 text-sm leading-relaxed text-fg-2">
                    {e.description || t("noDescription")}
                  </p>

                  <div className="flex flex-col gap-2 border-t border-border pt-3">
                    <div className="flex items-center justify-between">
                      {/* 실데이터는 toolCount 를 제공하지 않는다 — 목업 전용이던 도구 수 배지는 제거 */}
                      <Badge tone="neutral">
                        <span className="font-mono">{e.provider}</span>
                      </Badge>
                      {/* 설치 여부와 무관하게 추가 설치를 허용한다 — 같은 템플릿을 서로 다른
                          접속처(예: 앱 DB용 / 분석 DB용 postgres)에 이름만 달리해 여러 개 둘 수 있다.
                          종전에는 설치되면 버튼이 잠겨 두 번째 인스턴스를 만들 수 없었다. */}
                      {e.installed && <Badge tone="success">{t("installed")}</Badge>}
                      <TransportNoticeBadge notice={e.transportNotice} />
                      <DeclaredExtensionBadges extensions={e.declaredExtensions} />
                      <Button
                        size="sm"
                        variant={e.installed ? "outline" : "default"}
                        onClick={() => beginInstall(e)}
                      >
                        <Download className="h-4 w-4" />
                        {e.installed ? t("installAnother") : t("install")}
                      </Button>
                    </div>

                    {/* 설치 입력 폼 — 실행 인자(args_schema, 예: Filesystem 루트 경로) 다음에 자격증명(env_schema, Notion·GitHub 등) */}
                    {configuringId === e.id && (
                      <Dialog open onClose={closeInstall} title={e.name}>
                        <p className="mb-3 text-sm text-muted">{e.description || t("noDescription")}</p>
                        <form className="space-y-3" onSubmit={(event) => {
                          event.preventDefault();
                          if (!NAME_RE.test(nameDraft) || hasMissingRequired(e.argFields, argDraft)) return;
                          onInstall(installTarget(e, argDraft, nameDraft));
                          closeInstall();
                        }}>
                          <p className="text-xs font-medium text-fg">
                            {t("installFormTitle")}
                          </p>
                          <label className="flex flex-col gap-1">
                            <span className="text-xs text-fg-2">{t("nameLabel")}</span>
                            <input
                              value={nameDraft}
                              onChange={(ev) => setNameDraft(ev.target.value)}
                              pattern={NAME_RE.source}
                              maxLength={80}
                              placeholder="mcp-postgres-analytics"
                              className="h-8 w-full rounded-md border border-border bg-surface px-2 font-mono text-xs text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                            />
                            <span className="text-[11px] text-muted">{t("nameHint")}</span>
                          </label>
                          {e.argFields.map((f) => (
                            <label key={f.key} className="flex flex-col gap-1">
                              <span className="text-xs text-fg-2">
                                {f.title}
                                {!f.required && (
                                  <span className="ml-1 text-[11px] text-muted">{t("optionalTag")}</span>
                                )}
                              </span>
                              <input
                                type="text"
                                autoComplete="off"
                                value={argDraft[f.key] ?? ""}
                                onChange={(ev) =>
                                  setArgDraft((prev) => ({
                                    ...prev,
                                    [f.key]: ev.target.value,
                                  }))
                                }
                                placeholder={f.description || f.key}
                                className="h-8 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                              />
                            </label>
                          ))}
                          <div className="flex items-center justify-end gap-2 pt-1">
                            <Button
                              variant="outline"
                              size="sm"
                              type="button"
                              onClick={closeInstall}
                            >
                              {t("cancel")}
                            </Button>
                            <Button
                              size="sm"
                              disabled={!NAME_RE.test(nameDraft) || hasMissingRequired(e.argFields, argDraft)}
                              type="submit"
                            >
                              <Download className="h-4 w-4" />
                              {t("install")}
                            </Button>
                          </div>
                        </form>
                      </Dialog>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
