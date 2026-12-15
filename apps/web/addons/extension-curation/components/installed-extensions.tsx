"use client";

import { approvalTargetPath, customAgentPath } from "@/lib/workspace-targets";
import { useId, useState, type Dispatch, type SetStateAction } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toBcp47 } from "@/i18n/config";
import { formatDay } from "@/lib/date-format";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Drawer, DrawerHeader } from "@astryxdesign/core/Drawer";
import type { DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { VStack } from "@astryxdesign/core/VStack";
import { extensionWorkspacePath, matchesExtensionSearch } from "@/lib/extensions-workspace";
import { formatExtensionOrigin } from "@/lib/extension-origin";
import { AlertTriangle, Bot, Check, Loader2, Package, Puzzle, RefreshCw, Server, Share2, Trash2 } from "lucide-react";
import { NoticeList } from "@/components/install/install-messages";
import { StatusBadge, type StatusTone } from "@/components/ui/primitives";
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
import { confirmDialog } from "@/lib/confirm-dialog";

type UpdateCheckState =
  | { state: "checking" }
  | { state: "latest" }
  /* added — 같은 판에서 새로 들일 수 있게 된 구성요소 수(판이 바뀌었으면 0) */
  | { state: "available"; latestVersion: string | null; added: number }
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

function statusTone(status: string, enabled?: boolean): StatusTone {
  if (status === "active" && enabled !== false) return "success";
  if (status === "draft") return "warning";
  return "neutral";
}

/** 업데이트 확인 결과 → 그 줄의 상태 배지 색(강조 1 + 상태 3) */
const CHECK_TONE: Record<UpdateCheckState["state"], StatusTone> = {
  checking: "neutral",
  latest: "success",
  available: "accent",
  failed: "danger",
  updating: "neutral",
  updated: "success",
  review: "warning",
  applyFailed: "danger",
};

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
              <StatusBadge tone={statusTone(c.status, c.enabled)} label={statusLabel(c.status, c.enabled)} />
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
  const locale = toBcp47(useLocale());
  const drawerId = useId();
  /** 드로어 정보 — 설치한 날(설치 기록 시각), 없으면 빈 값 */
  const installedOn = (ext: UserExtension) => (ext.created_at ? formatDay(ext.created_at, new Date(), locale) : "");
  /** 드로어 정보 — 공개 범위(⋯ 메뉴의 선택지와 같은 이름) */
  const visibilityLabel = (v: ExtensionVisibility | undefined) =>
    v === "shared" ? t("share.optShared") : v === "organization" ? t("share.optOrganization") : t("share.optPrivate");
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
      const res = await ApiClient.post<ApiSuccess<{ updateAvailable: boolean; latestVersion: string | null; addedComponents?: number }>>(
        `/api/users/me/extensions/${id}/update-check`,
        {},
      );
      setCheck(id, res?.data?.updateAvailable
        ? { state: "available", latestVersion: res.data.latestVersion, added: res.data.addedComponents ?? 0 }
        : { state: "latest" });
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

  /** 제거 — 확인을 받고 지운다. 지웠으면 true(드로어에서 부르면 닫는다) */
  async function remove(id: string): Promise<boolean> {
    if (!(await confirmDialog({ message: t("removeConfirm"), confirmLabel: t("removeAria"), tone: "danger" }))) return false;
    const prev = extensions;
    onExtensions((list) => list.filter((e) => e.id !== id));
    try {
      await ApiClient.del(`/api/users/me/extensions/${id}`);
      return true;
    } catch {
      onExtensions(prev); // 실패 시 롤백
      return false;
    }
  }

  function checkLabel(check: UpdateCheckState): string {
    switch (check.state) {
      case "available":
        if (check.added > 0) return t("update.availableComponents", { count: check.added });
        return check.latestVersion && versionLabel(check.latestVersion)
          ? t("update.available", { version: check.latestVersion })
          : t("update.availableNoVersion");
      case "latest": return t("update.latest");
      case "updating": return t("update.updating");
      case "updated": return t("update.updated");
      case "review": return t("update.review", { reason: t(`update.reviewReason.${check.reason}`) });
      case "applyFailed": return t("update.applyFailed");
      default: return t("update.failed");
    }
  }

  /** ⋯ 메뉴 — 업데이트 확인 · 공개 범위 · 제거. 공개할 수 없는 원본은 공개 항목이 없다(이미 공개된 것은 되돌릴 수 있게 남긴다) */
  function rowMenu(ext: UserExtension, check: UpdateCheckState | undefined): DropdownMenuOption[] {
    const items: DropdownMenuOption[] = [];
    if (canRefetch(ext.manifest?.sourceKind)) {
      items.push({
        id: "check",
        label: t("update.checkAria"),
        icon: <RefreshCw className="h-4 w-4" />,
        isDisabled: check?.state === "checking" || !!bulk,
        onClick: () => void checkUpdate(ext.id),
      });
    }
    const visibility = ext.visibility ?? "private";
    if (isShareable(ext) || visibility !== "private") {
      if (activeOrgId || visibility === "organization") {
        const options: Array<{ value: ExtensionVisibility; label: string; disabled?: boolean }> = [
          { value: "private", label: t("share.optPrivate") },
          { value: "shared", label: t("share.optShared") },
          // 활성 조직이 없으면 새로 고를 수 없다 — 이미 조직 공개인 행은 현재 값을 보여 주기 위해 남긴다
          { value: "organization", label: t("share.optOrganization"), disabled: !activeOrgId },
        ];
        if (items.length) items.push({ type: "divider" });
        items.push({
          type: "section",
          id: "visibility",
          title: t("share.visibilityAria"),
          items: options.map((o) => ({
            id: `visibility-${o.value}`,
            label: o.label,
            endContent: visibility === o.value ? <Check aria-hidden="true" className="h-4 w-4 text-accent" /> : undefined,
            isDisabled: sharing === ext.id || !!o.disabled,
            onClick: () => void setVisibility(ext, o.value),
          })),
        });
      } else {
        items.push({
          id: "share",
          label: t("share.toggleAria"),
          icon: <Share2 className="h-4 w-4" />,
          endContent: visibility === "shared" ? <Check aria-hidden="true" className="h-4 w-4 text-accent" /> : undefined,
          isDisabled: sharing === ext.id,
          onClick: () => void toggleShare(ext),
        });
      }
    }
    const locked = ext.org_deployment?.removable === false;
    if (items.length) items.push({ type: "divider" });
    items.push({
      id: "remove",
      label: t("removeAria"),
      description: locked ? t("deployment.removeLocked") : undefined,
      icon: <Trash2 className="h-4 w-4" />,
      variant: "destructive",
      isDisabled: locked,
      onClick: () => void remove(ext.id),
    });
    return items;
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
          <Button
            variant="secondary"
            size="sm"
            isDisabled={!!bulk}
            icon={bulk?.phase === "checking" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            label={t("update.checkAll")}
            onClick={() => void checkAll()}
          />
          {(availableIds.length > 0 || bulk?.phase === "updating") && (
            <Button
              variant="primary"
              size="sm"
              isDisabled={!!bulk}
              tooltip={t("update.applyAllHint")}
              icon={bulk?.phase === "updating" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : undefined}
              label={t("update.applyAll", { count: bulk?.phase === "updating" ? bulk.total : availableIds.length })}
              onClick={() => void updateAll()}
            />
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
      <Card padding={0} className="overflow-hidden">
        <ul className="divide-y divide-border">
          {visibleExtensions.map((ext) => {
            const open = selectedId === ext.id;
            const check = checkOf(ext);
            const { version, revision } = installedLabels(ext);
            const orgs = ext.org_deployment?.organizations?.filter((org) => org.mode !== "default_off") ?? [];
            return (
              <li key={ext.id} className="flex flex-wrap items-start gap-x-3.5 gap-y-2 px-4 py-4">
                {/* 줄 머리 = 상세 열기. 좁은 화면에서는 동작이 다음 줄로 간다 — 이름이 가려진 채 누르지 않게 */}
                <button
                  type="button"
                  aria-expanded={open}
                  aria-haspopup="dialog"
                  onClick={() => onSelect(ext.id)}
                  className="flex min-w-0 flex-1 basis-60 items-start gap-3.5 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <span
                    aria-hidden="true"
                    className="grid h-10 w-10 shrink-0 place-items-center rounded-[11px] bg-surface-2 text-fg-2 shadow-[inset_0_0_0_1px_var(--border)]"
                  >
                    <Package className="h-[18px] w-[18px]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    {/* 좁은 폭(sm 미만)에서는 버전·권한 배지가 다음 줄로 내려가고 이름은 두 줄까지, 설명도 두 줄까지 보인다(시안 모바일).
                        한 줄에 묶여 있을 때는 390px 에서 이름 칸이 버전·배지에 밀려 글자 몇 개만 남았다. sm 이상은 한 줄 말줄임 그대로 */}
                    <span className="flex min-w-0 items-center gap-2 text-[14.5px] font-semibold text-fg max-sm:flex-wrap max-sm:gap-y-0.5">
                      <span data-testid="ext-name" className="max-sm:line-clamp-2 max-sm:break-words sm:truncate">{ext.name}</span>
                      {version && <span className="shrink-0 font-mono text-[13px] font-normal text-muted">v{version}</span>}
                      <ExtensionPermissionBadge ext={ext} />
                    </span>
                    <span data-testid="ext-description" className="mt-0.5 block text-[13px] text-muted max-sm:line-clamp-2 sm:truncate">
                      {ext.description || ext.source_url}
                      {revision && <span className="ml-1.5 font-mono">@{revision}</span>}
                    </span>
                  </span>
                </button>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  {check && OPENS_REVIEW.has(check.state) && (
                    <Button variant="secondary" size="sm" isDisabled={!!bulk} label={t("update.apply")} onClick={() => onInstall({ extensionId: ext.id })} />
                  )}
                  <MoreMenu
                    label={t("rowMenuAria", { name: ext.name })}
                    size="sm"
                    alignment="end"
                    items={rowMenu(ext, check)}
                  />
                </div>
                {/* 한 줄 메타 — 배포 · 공개 범위 · 조직 · 업데이트 상태(상태는 하나만) */}
                <div className="flex basis-full flex-wrap items-center gap-1.5 sm:pl-[54px]">
                  <DeploymentModeBadge mode={ext.org_deployment?.mode} />
                  {ext.visibility === "shared" && <StatusBadge tone="outline" icon={<Share2 className="h-3 w-3" />} label={t("share.shared")} />}
                  {ext.visibility === "organization" && <StatusBadge tone="outline" icon={<Share2 className="h-3 w-3" />} label={t("share.organization")} />}
                  {orgs.map((org) => <StatusBadge key={org.id} tone="outline" label={org.name} />)}
                  {check && check.state !== "checking" && (
                    <StatusBadge
                      tone={CHECK_TONE[check.state]}
                      icon={check.state === "updating" ? <Loader2 className="h-3 w-3 animate-spin" /> : check.state === "latest" || check.state === "updated" ? <Check className="h-3 w-3" /> : undefined}
                      label={checkLabel(check)}
                    />
                  )}
                  {check?.state === "checking" && <StatusBadge tone="neutral" icon={<Loader2 className="h-3 w-3 animate-spin" />} label={t("update.checkAria")} />}
                  {sharing === ext.id && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-muted" />}
                  {shareFailed === ext.id && (
                    <span role="alert" className="text-xs text-danger">{t("share.failed")}</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
      <Drawer
        isOpen={!!selected && !loading}
        onOpenChange={(open) => { if (!open) onSelect(undefined); }}
        label={selected?.name || workspaceText("plugin")}
        // 시안 v2 .x-drawer — 데스크톱 440, 모바일은 화면 폭
        width="min(27.5rem, 100vw)"
        experimental={{ isFullWidthOnMobile: true }}
      >
        {selected && (
          <VStack gap={4}>
            {/*
              시안 .x-drawer-h — 48 아이콘 칸(모서리 13 · surface-2 · 안쪽 1px 선) + 이름 + "v버전 · 공개 범위", 그 아래 배지 줄
              (배포 방식 · 권한 · 업데이트 상태 — 목록 줄과 같은 값만. 없는 값은 배지를 그리지 않는다)
            */}
            <DrawerHeader
              title={selected.name}
              subtitle={[
                installedLabels(selected).version && `v${installedLabels(selected).version}`,
                selected.visibility === "shared" ? t("share.shared") : selected.visibility === "organization" ? t("share.organization") : "",
              ].filter(Boolean).join(" · ")}
              startContent={
                <span
                  aria-hidden="true"
                  data-testid="ext-drawer-icon"
                  className="grid h-12 w-12 shrink-0 place-items-center rounded-[13px] bg-surface-2 text-fg-2 shadow-[inset_0_0_0_1px_var(--border)]"
                >
                  <Package className="h-[22px] w-[22px]" />
                </span>
              }
              onOpenChange={(open) => { if (!open) onSelect(undefined); }}
            />
            <div data-testid="ext-drawer-badges" className="flex flex-wrap items-center gap-2 empty:hidden">
              <DeploymentModeBadge mode={selected.org_deployment?.mode} />
              <ExtensionPermissionBadge ext={selected} />
              {(() => {
                const check = checkOf(selected);
                return check && check.state !== "checking" && check.state !== "updating"
                  ? <StatusBadge tone={CHECK_TONE[check.state]} icon={check.state === "latest" || check.state === "updated" ? <Check className="h-3 w-3" /> : undefined} label={checkLabel(check)} />
                  : null;
              })()}
            </div>
            {/* 정보 — 시안 .x-kv(110 · 1fr · 14px): 출처 · 설치한 날 · 공개 범위(X5). 설치한 사람은 서버가 주지 않아 두지 않는다 */}
            <section data-testid="ext-drawer-info" aria-labelledby={`${drawerId}-info`}>
              <h4 id={`${drawerId}-info`} className="mb-2 text-[13px] font-semibold text-fg-2">{t("info.title")}</h4>
              <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-sm">
                <dt className="text-fg-2">{t("info.source")}</dt>
                <dd className="m-0 min-w-0 break-all text-fg">{formatExtensionOrigin(selected.source_url, selected.source_ref)}</dd>
                {installedOn(selected) && (
                  <>
                    <dt className="text-fg-2">{t("info.installedAt")}</dt>
                    <dd className="m-0 text-fg">{installedOn(selected)}</dd>
                  </>
                )}
                <dt className="text-fg-2">{t("info.visibility")}</dt>
                <dd className="m-0 text-fg">{visibilityLabel(selected.visibility)}</dd>
              </dl>
            </section>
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
            {/* 단추 줄 — 시안 .x-drawer-f: 왼쪽 제거(빨간 글자), 오른쪽 구성요소 고르기 · 업데이트(X5). 행 ⋯ 메뉴와 같은 동작 */}
            {(() => {
              const check = checkOf(selected);
              const locked = selected.org_deployment?.removable === false;
              const refetchable = canRefetch(selected.manifest?.sourceKind);
              const updatable = !!check && OPENS_REVIEW.has(check.state);
              return (
                <div data-testid="ext-drawer-actions" className="flex flex-col gap-1.5 border-t border-border pt-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger"
                      icon={<Trash2 className="h-[15px] w-[15px]" />}
                      label={t("drawerRemove")}
                      isDisabled={locked}
                      tooltip={locked ? t("deployment.removeLocked") : undefined}
                      onClick={() => {
                        const id = selected.id;
                        void remove(id).then((removed) => { if (removed) onSelect(undefined); });
                      }}
                    />
                    <div className="ml-auto flex flex-wrap items-center gap-2">
                      {refetchable && (
                        <Button
                          variant="secondary"
                          size="sm"
                          label={t("manageComponents")}
                          onClick={() => {
                            onSelect(undefined);
                            onInstall({ extensionId: selected.id });
                          }}
                        />
                      )}
                      {updatable && (
                        <Button
                          variant="primary"
                          size="sm"
                          isDisabled={!!bulk}
                          label={t("update.apply")}
                          onClick={() => {
                            onSelect(undefined);
                            onInstall({ extensionId: selected.id });
                          }}
                        />
                      )}
                    </div>
                  </div>
                  {refetchable && <p className="text-xs text-muted">{t("manageHint")}</p>}
                </div>
              );
            })()}
          </VStack>
        )}
      </Drawer>
    </>
  );
}
