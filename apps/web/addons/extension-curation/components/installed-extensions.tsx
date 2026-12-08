"use client";

import { approvalTargetPath, customAgentPath } from "@/lib/workspace-targets";
import { useState, type Dispatch, type SetStateAction } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Drawer, DrawerHeader } from "@astryxdesign/core/Drawer";
import { VStack } from "@astryxdesign/core/VStack";
import { extensionWorkspacePath, matchesExtensionSearch } from "@/lib/extensions-workspace";
import { formatExtensionOrigin } from "@/lib/extension-origin";
import { AlertTriangle, Bot, ChevronDown, Loader2, Package, Puzzle, RefreshCw, Server, Share2, Trash2 } from "lucide-react";
import { NoticeList } from "@/components/install/install-messages";
import { Button } from "@/components/ui/primitives";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import {
  applyBody,
  bulkUpdateReview,
  canRefetch,
  defaultSelection,
  installedLabels,
  installFailure,
  isShareable,
  needsReplan,
  parseNotice,
  planState,
  versionLabel,
  type BulkReviewReason,
  type InstallTarget,
} from "@/lib/install-plan";
import { applyInstallPlan, createInstallPlan, discardInstallPlan } from "@/lib/install-api";
import { useAppStore } from "@/lib/store";
import type { ExtensionComponents, ExtensionVisibility, UserExtension } from "../types";
import { DeploymentModeBadge } from "./extension-deployment-badge";
import { ExtensionPermissionBadge, ExtensionPermissionPanel } from "./extension-permission-panel";

type UpdateCheckState =
  | { state: "checking" }
  | { state: "latest" }
  | { state: "available"; latestVersion: string | null }
  | { state: "failed" }
  /* 한꺼번에 업데이트 — 그 줄의 결과 */
  | { state: "updating" }
  | { state: "updated" }
  | { state: "review"; reason: BulkReviewReason | "choices" }
  | { state: "applyFailed" };

/** 업데이트 화면을 열어 사람이 마무리할 수 있는 상태 */
const OPENS_REVIEW: ReadonlySet<UpdateCheckState["state"]> = new Set(["available", "review", "applyFailed"]);

/** 한 줄의 결과와 그 결과를 낸 때의 설치본 */
interface RowCheck { check: UpdateCheckState; installed: string }

/** 설치본을 가리키는 값 — 업데이트를 적용하면 서버가 원본의 새 커밋(내용 해시)을 적어 바뀐다 */
const installedRevision = (ext: Pick<UserExtension, "version" | "source_ref">) => `${ext.version}@${ext.source_ref}`;

/**
 * 지금 설치본에 대한 결과. 목록을 다시 읽어도 결과는 남는다 — 한 줄을 업데이트 화면에서 적용할 때마다 나머지 줄의
 * 결과가 지워져 다시 "모두 확인" 을 눌러야 했다. 확인한 뒤 설치본이 바뀐 줄만 바꾼다: 업데이트를 권하던 줄은
 * 적용된 것이고, 그 밖의 결과는 지난 설치본의 것이라 버린다.
 */
function currentCheck(row: RowCheck | undefined, ext: UserExtension): UpdateCheckState | undefined {
  if (!row || row.installed === installedRevision(ext)) return row?.check;
  return row.check.state === "updated" || OPENS_REVIEW.has(row.check.state) ? { state: "updated" } : undefined;
}

/** "모두 확인" 이 원본에 동시에 묻는 수 — 원본(GitHub 등)을 한꺼번에 두드리지 않게 */
const UPDATE_CHECK_CONCURRENCY = 3;

interface BulkProgress { phase: "checking" | "updating"; done: number; total: number }
interface BulkSummary { updated: number; review: number; failed: number }

/** 항목마다 일을 하되 동시에 limit 개까지만 */
async function forEachLimited<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** 업데이트 한 건 — 계획을 만들어 사람이 볼 것이 없으면 기본 선택 그대로 적용한다. 계획이 낡았으면 한 번 다시 만든다 */
async function updateExtension(id: string, retried = false): Promise<UpdateCheckState> {
  let planId: string | null = null;
  try {
    const created = await createInstallPlan({ extensionId: id });
    if (!("plan" in created)) return { state: "review", reason: "choices" };
    const plan = created.plan;
    planId = plan.id;
    if (planState(plan) !== "update") {
      void discardInstallPlan(plan.id);
      return { state: "latest" };
    }
    const reason = bulkUpdateReview(plan);
    if (reason) {
      void discardInstallPlan(plan.id);
      return { state: "review", reason };
    }
    planId = null; // 적용을 보낸 계획은 버리지 않는다(실패해도 서버가 만료로 지운다)
    await applyInstallPlan(plan.id, applyBody(plan, defaultSelection(plan), {}));
    return { state: "updated" };
  } catch (e) {
    if (planId) void discardInstallPlan(planId);
    const { code } = installFailure(e);
    if (code === "INSTALL_PLAN_APPLIED") return { state: "updated" };
    if (!retried && needsReplan(code)) return updateExtension(id, true);
    return { state: "applyFailed" };
  }
}

function statusClass(status: string) {
  if (status === "active") return "text-success";
  if (status === "draft") return "text-warn";
  return "text-muted";
}

function ComponentGroup({
  Icon,
  label,
  items,
  hrefFor,
}: {
  Icon: typeof Puzzle;
  label: string;
  items: Array<{ id: string; name: string; status: string; enabled?: boolean }>;
  hrefFor: (id: string, status: string) => string;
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
              <Link className="truncate text-accent underline-offset-4 hover:underline" href={hrefFor(c.id, c.status)}>{c.name}</Link>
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
  query,
  selectedId,
  refreshKey,
  onSelect,
  onInstall,
}: {
  extensions: UserExtension[];
  loading: boolean;
  onExtensions: Dispatch<SetStateAction<UserExtension[]>>;
  query: string;
  selectedId?: string;
  refreshKey: number;
  onSelect: (id: string | undefined) => void;
  onInstall: (target: InstallTarget) => void;
}) {
  const t = useTranslations("extensions");
  const [updateChecks, setUpdateChecks] = useState<Record<string, RowCheck>>({});
  const [bulk, setBulk] = useState<BulkProgress | null>(null);
  const [bulkSummary, setBulkSummary] = useState<BulkSummary | null>(null);
  const [sharing, setSharing] = useState<string | null>(null);
  const [shareFailed, setShareFailed] = useState<string | null>(null);
  // 활성 조직이 있을 때만 "조직" 공개를 고를 수 있다(서버도 활성 조직에만 공개한다 — custom-agents 와 같은 규칙)
  const activeOrgId = useAppStore((s) => s.auth.currentUser?.activeOrgId ?? null);

  const workspaceText = useTranslations("extensionWorkspace");
  const selected = extensions.find((extension) => extension.id === selectedId);
  const { data: comp, isPending: detailLoading } = useQuery({
    queryKey: ["extension-components", selectedId, refreshKey],
    enabled: !!selected,
    queryFn: async ({ signal }) => {
      const response = await ApiClient.get<ApiSuccess<{ components: ExtensionComponents }>>(
        `/api/users/me/extensions/${encodeURIComponent(selected!.id)}`, { signal },
      );
      return response.data.components;
    },
  });
  const visibleExtensions = extensions.filter((extension) => matchesExtensionSearch(query, extension.name, extension.description, extension.source_url));
  /** 원본을 다시 읽을 수 있는(업데이트할 수 있는) 확장 — 보이는 것만 */
  const refetchable = visibleExtensions.filter((extension) => canRefetch(extension.manifest?.sourceKind));
  const checkOf = (extension: UserExtension) => currentCheck(updateChecks[extension.id], extension);
  const availableIds = refetchable.filter((extension) => checkOf(extension)?.state === "available").map((extension) => extension.id);
  /** 결과는 확인을 시작한 때의 설치본에 묶는다 */
  const setCheck = (id: string, check: UpdateCheckState) => {
    const extension = extensions.find((candidate) => candidate.id === id);
    const installed = extension ? installedRevision(extension) : "";
    setUpdateChecks((prev) => ({ ...prev, [id]: { check, installed } }));
  };
  const step = () => setBulk((prev) => (prev ? { ...prev, done: prev.done + 1 } : prev));

  async function checkUpdate(id: string) {
    setCheck(id, { state: "checking" });
    try {
      const res = await ApiClient.post<ApiSuccess<{ updateAvailable: boolean; latestVersion: string | null }>>(
        `/api/users/me/extensions/${id}/update-check`,
        {},
      );
      setCheck(id, res?.data?.updateAvailable ? { state: "available", latestVersion: res.data.latestVersion } : { state: "latest" });
    } catch {
      setCheck(id, { state: "failed" });
    }
  }

  /** 보이는 확장 모두 업데이트 확인 */
  async function checkAll() {
    const ids = refetchable.map((extension) => extension.id);
    setBulkSummary(null);
    setBulk({ phase: "checking", done: 0, total: ids.length });
    await forEachLimited(ids, UPDATE_CHECK_CONCURRENCY, async (id) => {
      await checkUpdate(id);
      step();
    });
    setBulk(null);
  }

  /**
   * 업데이트가 있는 확장을 차례로 업데이트한다 — 누르는 것이 승인이다. 권한·지워지는 구성요소·새로 실행될
   * MCP 서버·채울 값이 있는 것은 적용하지 않고 "검토 필요" 로 남겨 그 줄의 업데이트 화면에서 마무리한다.
   * 목록은 마지막에 한 번 다시 읽는다.
   */
  async function updateAll() {
    const ids = availableIds;
    const summary: BulkSummary = { updated: 0, review: 0, failed: 0 };
    setBulkSummary(null);
    setBulk({ phase: "updating", done: 0, total: ids.length });
    for (const id of ids) {
      setCheck(id, { state: "updating" });
      const outcome = await updateExtension(id);
      setCheck(id, outcome);
      if (outcome.state === "updated") summary.updated += 1;
      else if (outcome.state === "review") summary.review += 1;
      else if (outcome.state === "applyFailed") summary.failed += 1;
      step();
    }
    if (summary.updated > 0) {
      try {
        const res = await ApiClient.get<ApiSuccess<{ extensions: UserExtension[] }>>("/api/users/me/extensions");
        if (res?.data?.extensions) onExtensions(res.data.extensions);
      } catch {
        /* 목록은 다음에 열 때 다시 읽는다 */
      }
    }
    setBulk(null);
    setBulkSummary(summary);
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
  if (visibleExtensions.length === 0 && !selected) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border py-12 text-center text-muted">
        <Package className="h-8 w-8 opacity-50" />
        <p className="text-sm">{selectedId ? workspaceText("itemMissing") : query ? workspaceText("noMatches") : t("empty")}</p>
      </div>
    );
  }
  return (
    <>
      {refetchable.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={!!bulk} onClick={() => void checkAll()}>
            {bulk?.phase === "checking" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {t("update.checkAll")}
          </Button>
          {(availableIds.length > 0 || bulk?.phase === "updating") && (
            <Button size="sm" disabled={!!bulk} title={t("update.applyAllHint")} onClick={() => void updateAll()}>
              {bulk?.phase === "updating" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t("update.applyAll", { count: bulk?.phase === "updating" ? bulk.total : availableIds.length })}
            </Button>
          )}
          <span role="status" className="text-xs text-muted">
            {bulk
              ? t(bulk.phase === "checking" ? "update.checkingAll" : "update.applyingAll", { done: bulk.done, total: bulk.total })
              : bulkSummary
              ? `${t("update.summary", { ...bulkSummary })}${bulkSummary.review > 0 ? ` ${t("update.reviewHint")}` : ""}`
              : ""}
          </span>
        </div>
      )}
      <ul className="space-y-2">
        {visibleExtensions.map((ext) => {
          const open = selectedId === ext.id;
          const check = checkOf(ext);
          const { version, revision } = installedLabels(ext);
          return (
            <li key={ext.id} className="rounded-lg border border-border">
              {/* 좁은 화면에서는 버튼들이 다음 줄로 간다 — 이름이 가려진 채 제거를 누르지 않게 */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-haspopup="dialog"
                  onClick={() => onSelect(ext.id)}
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
                      className={`flex shrink-0 items-center gap-1 whitespace-nowrap text-xs ${
                        check.state === "available" || check.state === "review"
                          ? "text-warn"
                          : check.state === "latest" || check.state === "updated"
                          ? "text-success"
                          : check.state === "applyFailed"
                          ? "text-danger"
                          : "text-muted"
                      }`}
                    >
                      {check.state === "updating" && <Loader2 className="h-3 w-3 animate-spin" />}
                      {check.state === "available"
                        ? check.latestVersion && versionLabel(check.latestVersion)
                          ? t("update.available", { version: check.latestVersion })
                          : t("update.availableNoVersion")
                        : check.state === "latest"
                        ? t("update.latest")
                        : check.state === "updating"
                        ? t("update.updating")
                        : check.state === "updated"
                        ? t("update.updated")
                        : check.state === "review"
                        ? t("update.review", { reason: t(`update.reviewReason.${check.reason}`) })
                        : check.state === "applyFailed"
                        ? t("update.applyFailed")
                        : t("update.failed")}
                    </span>
                  )}
                  {check && OPENS_REVIEW.has(check.state) && (
                    <Button variant="outline" size="sm" disabled={!!bulk} onClick={() => onInstall({ extensionId: ext.id })}>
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
                  {ext.org_deployment?.organizations?.filter((org) => org.mode !== "default_off").map((org) => (
                    <span className="text-xs text-muted" key={org.id}>{org.name}</span>
                  ))}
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
                      disabled={check?.state === "checking" || !!bulk}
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
            </li>
          );
        })}
      </ul>
      <Drawer
        isOpen={!!selected && !loading}
        onOpenChange={(open) => { if (!open) onSelect(undefined); }}
        label={selected?.name || workspaceText("plugin")}
        width="min(32rem, 100vw)"
        experimental={{ isFullWidthOnMobile: true }}
      >
        {selected && (
          <VStack gap={4}>
            <DrawerHeader title={selected.name} subtitle={selected.version} onOpenChange={(open) => { if (!open) onSelect(undefined); }} />
            <p className="break-all text-sm text-muted">{formatExtensionOrigin(selected.source_url, selected.source_ref)}</p>
            <ExtensionPermissionPanel
              ext={selected}
              onUpdated={(patch) =>
                onExtensions((list) => list.map((extension) => extension.id === selected.id ? { ...extension, ...patch } : extension))
              }
            />
            {detailLoading ? (
              <p role="status" className="text-sm text-muted">{workspaceText("loading")}</p>
            ) : comp ? (
              <>
                <ComponentGroup
                  Icon={Puzzle}
                  label={t("skills")}
                  items={comp.skills}
                  hrefFor={(id, status) => status === "draft" ? approvalTargetPath("skills", id) : extensionWorkspacePath({ type: "skill", item: id, edit: true })}
                />
                <ComponentGroup
                  Icon={Server}
                  label={t("mcpServers")}
                  items={comp.mcpServers}
                  hrefFor={(id, status) => status === "draft" ? approvalTargetPath("mcp", id) : extensionWorkspacePath({ type: "mcp", item: id })}
                />
                {!!comp.agents?.length && (
                  <ComponentGroup Icon={Bot} label={t("agents")} items={comp.agents} hrefFor={(id, status) => status === "draft" ? approvalTargetPath("agents", id) : customAgentPath(id)} />
                )}
                {hasDraft(comp) && <p className="text-xs text-muted">{t("approvalHint")}</p>}
              </>
            ) : <p role="alert" className="text-sm text-danger">{t("detailFailed")}</p>}
            {!!selected.manifest?.warnings?.length && (
              <VStack gap={2}>
                <p className="flex items-center gap-1.5 text-xs font-medium text-warn">
                  <AlertTriangle className="h-3.5 w-3.5" /> {t("report.title")}
                </p>
                <NoticeList notices={selected.manifest.warnings.map(parseNotice)} />
                <p className="text-xs text-muted">{t("report.hint")}</p>
              </VStack>
            )}
            {canRefetch(selected.manifest?.sourceKind) && (
              <VStack gap={2} hAlign="start">
                <Button variant="outline" size="sm" onClick={() => {
                  onSelect(undefined);
                  onInstall({ extensionId: selected.id });
                }}>
                  {t("manageComponents")}
                </Button>
                <p className="text-xs text-muted">{t("manageHint")}</p>
              </VStack>
            )}
          </VStack>
        )}
      </Drawer>
    </>
  );
}
