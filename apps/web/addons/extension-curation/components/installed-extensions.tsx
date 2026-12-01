"use client";

import { useState, type Dispatch, type SetStateAction } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, Bot, ChevronDown, Loader2, Package, Puzzle, RefreshCw, Server, Share2, Trash2 } from "lucide-react";
import { NoticeList } from "@/components/install/install-messages";
import { Button } from "@/components/ui/primitives";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import { installedLabels, canRefetch, isShareable, parseNotice, versionLabel, type InstallTarget } from "@/lib/install-plan";
import { useAppStore } from "@/lib/store";
import type { ExtensionComponents, ExtensionVisibility, UserExtension } from "../types";
import { DeploymentModeBadge } from "./extension-deployment-badge";
import { ExtensionPermissionBadge, ExtensionPermissionPanel } from "./extension-permission-panel";

type UpdateCheckState =
  | { state: "checking" }
  | { state: "latest" }
  | { state: "available"; latestVersion: string | null }
  | { state: "failed" };

function statusClass(status: string) {
  if (status === "active") return "text-success";
  if (status === "draft") return "text-warn";
  return "text-muted";
}

function ComponentGroup({
  Icon,
  label,
  items,
}: {
  Icon: typeof Puzzle;
  label: string;
  items: Array<{ id: string; name: string; status: string; enabled?: boolean }>;
}) {
  const t = useTranslations("extensions");
  const statusLabel = (status: string, enabled?: boolean) => {
    if (status === "active" && enabled === false) return t("status.disabled");
    if (status === "active") return t("status.active");
    if (status === "draft") return t("status.draft");
    if (status === "archived") return t("status.archived");
    return status;
  };
  return (
    <div>
      <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-fg-2">
        <Icon className="h-3.5 w-3.5" /> {label} ({items.length})
      </p>
      {items.length === 0 ? (
        <p className="text-xs text-muted">{t("none")}</p>
      ) : (
        <ul className="space-y-1">
          {items.map((c) => (
            <li key={c.id} className="flex items-center justify-between text-xs">
              <span className="truncate text-fg">{c.name}</span>
              <span className={statusClass(c.status)}>{statusLabel(c.status, c.enabled)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const hasDraft = (comp: ExtensionComponents) =>
  [...comp.skills, ...comp.mcpServers, ...(comp.agents ?? [])].some((c) => c.status === "draft");

/** 설치된 확장 — 구성요소 상태, 업데이트 확인, 공개범위, 제거 */
export function InstalledExtensions({
  extensions,
  loading,
  onExtensions,
  onShared,
  onInstall,
}: {
  extensions: UserExtension[];
  loading: boolean;
  onExtensions: Dispatch<SetStateAction<UserExtension[]>>;
  /** 공개범위를 바꿨다 — 갤러리를 새로 읽는다 */
  onShared: () => void;
  onInstall: (target: InstallTarget) => void;
}) {
  const t = useTranslations("extensions");
  const [openId, setOpenId] = useState<string | null>(null);
  const [components, setComponents] = useState<Record<string, ExtensionComponents>>({});
  const [detailLoading, setDetailLoading] = useState(false);
  const [updateChecks, setUpdateChecks] = useState<Record<string, UpdateCheckState>>({});
  const [sharing, setSharing] = useState<string | null>(null);
  const [shareFailed, setShareFailed] = useState<string | null>(null);
  // 활성 조직이 있을 때만 "조직" 공개를 고를 수 있다(서버도 활성 조직에만 공개한다 — custom-agents 와 같은 규칙)
  const activeOrgId = useAppStore((s) => s.auth.currentUser?.activeOrgId ?? null);

  async function toggleDetail(id: string) {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    if (!components[id]) {
      setDetailLoading(true);
      try {
        const res = await ApiClient.get<ApiSuccess<{ components: ExtensionComponents }>>(
          `/api/users/me/extensions/${id}`,
        );
        if (res?.data?.components) {
          setComponents((prev) => ({ ...prev, [id]: res.data.components }));
        }
      } catch {
        /* 상세 실패 — 요약만 표시 */
      } finally {
        setDetailLoading(false);
      }
    }
  }

  async function checkUpdate(id: string) {
    setUpdateChecks((prev) => ({ ...prev, [id]: { state: "checking" } }));
    try {
      const res = await ApiClient.post<ApiSuccess<{ updateAvailable: boolean; latestVersion: string | null }>>(
        `/api/users/me/extensions/${id}/update-check`,
        {},
      );
      if (res?.data?.updateAvailable) {
        setUpdateChecks((prev) => ({ ...prev, [id]: { state: "available", latestVersion: res.data.latestVersion } }));
      } else {
        setUpdateChecks((prev) => ({ ...prev, [id]: { state: "latest" } }));
      }
    } catch {
      setUpdateChecks((prev) => ({ ...prev, [id]: { state: "failed" } }));
    }
  }

  async function toggleShare(ext: UserExtension) {
    return setVisibility(ext, ext.visibility === "shared" ? "private" : "shared");
  }

  async function setVisibility(ext: UserExtension, next: ExtensionVisibility) {
    if (sharing || next === (ext.visibility ?? "private")) return;
    setSharing(ext.id);
    setShareFailed(null);
    try {
      await ApiClient.patch(`/api/users/me/extensions/${ext.id}/visibility`, { visibility: next });
      onExtensions((list) => list.map((e) => (e.id === ext.id ? { ...e, visibility: next } : e)));
      onShared();
    } catch {
      setShareFailed(ext.id);
    } finally {
      setSharing(null);
    }
  }

  async function remove(id: string) {
    if (!window.confirm(t("removeConfirm"))) return;
    const prev = extensions;
    onExtensions((list) => list.filter((e) => e.id !== id));
    try {
      await ApiClient.del(`/api/users/me/extensions/${id}`);
    } catch {
      onExtensions(prev); // 실패 시 롤백
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-10 text-muted">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }
  if (extensions.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border py-12 text-center text-muted">
        <Package className="h-8 w-8 opacity-50" />
        <p className="text-sm">{t("empty")}</p>
      </div>
    );
  }
  return (
    <ul className="space-y-2">
      {extensions.map((ext) => {
        const open = openId === ext.id;
        const comp = components[ext.id];
        const check = updateChecks[ext.id];
        const { version, revision } = installedLabels(ext);
        return (
          <li key={ext.id} className="rounded-lg border border-border">
            {/* 좁은 화면에서는 버튼들이 다음 줄로 간다 — 이름이 가려진 채 제거를 누르지 않게 */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => void toggleDetail(ext.id)}
                className="flex min-w-0 flex-1 basis-60 items-center gap-3 text-left"
              >
                <Package className="h-4 w-4 shrink-0 text-accent" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-fg">
                    {ext.name}
                    {version && <span className="ml-1.5 font-mono text-xs text-muted">v{version}</span>}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted">
                    {ext.description || ext.source_url}
                    {revision && <span className="ml-1.5 font-mono">@{revision}</span>}
                  </span>
                </span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
                />
              </button>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                {check && check.state !== "checking" && (
                  <span
                    className={`shrink-0 whitespace-nowrap text-xs ${
                      check.state === "available" ? "text-warn" : check.state === "latest" ? "text-success" : "text-muted"
                    }`}
                  >
                    {check.state === "available"
                      ? check.latestVersion && versionLabel(check.latestVersion)
                        ? t("update.available", { version: check.latestVersion })
                        : t("update.availableNoVersion")
                      : check.state === "latest"
                      ? t("update.latest")
                      : t("update.failed")}
                  </span>
                )}
                {check?.state === "available" && (
                  <Button variant="outline" size="sm" onClick={() => onInstall({ extensionId: ext.id })}>
                    {t("update.apply")}
                  </Button>
                )}
                {ext.visibility === "shared" && (
                  <span className="shrink-0 whitespace-nowrap text-xs text-accent">{t("share.shared")}</span>
                )}
                {ext.visibility === "organization" && (
                  <span className="shrink-0 whitespace-nowrap text-xs text-accent">{t("share.organization")}</span>
                )}
                <ExtensionPermissionBadge ext={ext} />
                <DeploymentModeBadge mode={ext.org_deployment?.mode} />
                {shareFailed === ext.id && (
                  <span role="alert" className="text-xs text-danger">{t("share.failed")}</span>
                )}
                {/* 공개할 수 없는 원본 — 이미 공개된 것은 되돌릴 수 있게 남긴다 */}
                {!isShareable(ext) && (ext.visibility ?? "private") === "private" ? null : activeOrgId || ext.visibility === "organization" ? (
                  <select
                    aria-label={t("share.visibilityAria")}
                    value={ext.visibility ?? "private"}
                    disabled={sharing === ext.id}
                    onChange={(e) => void setVisibility(ext, e.target.value as ExtensionVisibility)}
                    className="h-8 rounded-md border border-border-strong bg-surface px-2 text-xs text-fg outline-none transition focus:border-accent"
                  >
                    <option value="private">{t("share.optPrivate")}</option>
                    <option value="shared">{t("share.optShared")}</option>
                    {/* 활성 조직이 없으면 새로 고를 수 없다 — 이미 조직 공개인 행은 현재 값을 보여 주기 위해 남긴다 */}
                    {(activeOrgId || ext.visibility === "organization") && (
                      <option value="organization" disabled={!activeOrgId}>{t("share.optOrganization")}</option>
                    )}
                  </select>
                ) : (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("share.toggleAria")}
                    disabled={sharing === ext.id}
                    onClick={() => void toggleShare(ext)}
                  >
                    {sharing === ext.id ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Share2 className={`h-4 w-4 ${ext.visibility === "shared" ? "text-accent" : ""}`} />
                    )}
                  </Button>
                )}
                {canRefetch(ext.manifest?.sourceKind) && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("update.checkAria")}
                    disabled={check?.state === "checking"}
                    onClick={() => void checkUpdate(ext.id)}
                  >
                    {check?.state === "checking" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RefreshCw className="h-4 w-4" />
                    )}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("removeAria")}
                  disabled={ext.org_deployment?.removable === false}
                  title={ext.org_deployment?.removable === false ? t("deployment.removeLocked") : undefined}
                  onClick={() => void remove(ext.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
            {open && (
              <div className="space-y-3 border-t border-border px-3.5 py-3">
                {detailLoading && !comp ? (
                  <div className="flex justify-center py-4 text-muted">
                    <Loader2 className="h-4 w-4 animate-spin" />
                  </div>
                ) : comp ? (
                  <>
                    <ComponentGroup Icon={Puzzle} label={t("skills")} items={comp.skills} />
                    <ComponentGroup Icon={Server} label={t("mcpServers")} items={comp.mcpServers} />
                    {(comp.agents?.length ?? 0) > 0 && <ComponentGroup Icon={Bot} label={t("agents")} items={comp.agents!} />}
                    {hasDraft(comp) && <p className="text-xs text-muted">{t("approvalHint")}</p>}
                    {(ext.manifest?.warnings?.length ?? 0) > 0 && (
                      <div>
                        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-warn">
                          <AlertTriangle className="h-3.5 w-3.5" /> {t("report.title")}
                        </p>
                        <NoticeList notices={ext.manifest!.warnings!.map(parseNotice)} />
                        <p className="mt-1 text-xs text-muted">{t("report.hint")}</p>
                      </div>
                    )}
                    <ExtensionPermissionPanel
                      ext={ext}
                      onUpdated={(patch) =>
                        onExtensions((list) => list.map((e) => (e.id === ext.id ? { ...e, ...patch } : e)))
                      }
                    />
                    {canRefetch(ext.manifest?.sourceKind) && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <Button variant="outline" size="sm" onClick={() => onInstall({ extensionId: ext.id })}>
                          {t("manageComponents")}
                        </Button>
                        <p className="min-w-0 flex-1 text-xs text-muted">{t("manageHint")}</p>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-muted">{t("detailFailed")}</p>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
