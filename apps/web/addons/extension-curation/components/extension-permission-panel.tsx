"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Database, Globe, KeyRound, Loader2, ShieldAlert, ShieldCheck, ShieldQuestion } from "lucide-react";
import type { ApiSuccess } from "@openmake/shared-types";
import { Button, StatusBadge, type StatusTone } from "@/components/ui/primitives";
import { ApiClient, ApiError } from "@/lib/api-client";
import {
  approveErrorKey,
  approveOutcomeMessages,
  extensionPermissionView,
  permissionBadgeKey,
  permissionFieldsFromView,
  permissionImpactKey,
  permissionLabelKey,
  permissionToneClass,
  type ApproveResponse,
  type ExtensionPermissionFields,
  type ExtensionPermissionKind,
  type PermissionMessage,
} from "@/lib/extension-permission-state";
import { confirmDialog } from "@/lib/confirm-dialog";

type PermissionExtension = ExtensionPermissionFields & { id: string };

const ICONS: Record<Exclude<ExtensionPermissionKind, "unknown">, typeof ShieldCheck> = {
  reviewed: ShieldCheck,
  legacy: ShieldQuestion,
  reviewRequired: ShieldAlert,
};

/** 권한 행 아이콘 — 모르는 권한은 열쇠 */
const PERMISSION_ICONS: Record<string, typeof ShieldCheck> = {
  "network:internet": Globe,
  "database:addon": Database,
};

/** 권한 상태 → 배지 색(상태 3 + 중립) */
const PERMISSION_TONE: Record<ExtensionPermissionKind, StatusTone> = {
  reviewed: "success",
  legacy: "neutral",
  reviewRequired: "warning",
  unknown: "neutral",
};

/** 목록 행 머리의 권한 상태 배지 — 서버가 상태를 주지 않으면(구 API) 그리지 않는다 */
export function ExtensionPermissionBadge({ ext }: { ext: PermissionExtension }) {
  const t = useTranslations("extensions.permissions");
  const view = extensionPermissionView(ext);
  const key = permissionBadgeKey(view.kind);
  if (!key) return null;
  return (
    <StatusBadge data-testid="ext-permission-badge" data-kind={view.kind} tone={PERMISSION_TONE[view.kind]} label={t(key)} />
  );
}

/** 상세 패널 — 요청 권한·막힌 권한·영향과 복구 안내·재승인 버튼 */
export function ExtensionPermissionPanel({
  ext,
  onUpdated,
}: {
  ext: PermissionExtension;
  onUpdated: (patch: ExtensionPermissionFields) => void;
}) {
  const t = useTranslations("extensions.permissions");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const headingId = useId();
  const view = extensionPermissionView(ext);
  if (view.kind === "unknown") return null;

  const Icon = ICONS[view.kind];
  const impactKey = permissionImpactKey(view.kind);
  const labelOf = (permission: string): string => {
    const key = permissionLabelKey(permission);
    return key ? t(key) : permission;
  };
  const requestedText = view.requested.length === 0 ? t("noneRequested") : view.requested.map(labelOf).join(", ");
  const messageText = (m: PermissionMessage): string => {
    if (m.key === "restored") return t("restored", { count: m.count });
    if (m.key === "reinstallRemote") return t("reinstallRemote", { names: m.names });
    return t("approved");
  };

  async function approve() {
    if (!(await confirmDialog({ message: t("approveConfirm", { perms: requestedText }), confirmLabel: t("approve") }))) return;
    setBusy(true);
    setMessages([]);
    try {
      const res = await ApiClient.post<ApiSuccess<ApproveResponse>>(
        `/api/users/me/extensions/${ext.id}/permissions/approve`,
        {},
      );
      if (res?.data) {
        onUpdated(permissionFieldsFromView(res.data.permissions));
        setMessages(approveOutcomeMessages(res.data).map(messageText));
      }
    } catch (e) {
      setMessages([t(approveErrorKey(e instanceof ApiError ? e.status : undefined))]);
    } finally {
      setBusy(false);
    }
  }

  const blocked = new Set(view.blocked);
  return (
    <section data-testid="ext-permission-panel" aria-labelledby={headingId}>
      {/* 시안 v2 .x-drawer-b section h4 — 13/600 secondary */}
      <h4 id={headingId} className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-fg-2">
        <Icon aria-hidden className={`h-3.5 w-3.5 ${permissionToneClass(view.kind)}`} /> {t("title")}
      </h4>
      {/* 권한 행 — 시안 .x-perm: 아이콘 · 이름 · 오른쪽 배지(승인됨 / 막힘), surface-2 · 모서리 element · 14px (X5) */}
      {view.requested.length > 0 ? (
        <ul data-testid="ext-permission-rows" aria-label={t("requested")} className="space-y-1.5">
          {view.requested.map((permission) => {
            const RowIcon = PERMISSION_ICONS[permission] ?? KeyRound;
            // 막힘(재승인 전) · 승인됨 · 기본 허용(권한 선언이 없는 예전 확장 — 승인한 적은 없지만 막히지 않는다)
            const badge = blocked.has(permission)
              ? { tone: "warning" as const, label: t("rowBlocked") }
              : view.kind === "legacy"
                ? { tone: "neutral" as const, label: t("rowImplicit") }
                : { tone: "success" as const, label: t("rowGranted") };
            return (
              <li
                key={permission}
                data-permission={permission}
                className="flex items-center gap-2.5 rounded-[var(--radius-element)] bg-surface-2 px-3 py-2.5 text-sm text-fg"
              >
                <RowIcon aria-hidden className="h-4 w-4 shrink-0 text-fg-2" />
                <span className="min-w-0 flex-1">{labelOf(permission)}</span>
                <StatusBadge tone={badge.tone} label={badge.label} />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t("noneRequested")}</p>
      )}
      {view.blocked.length > 0 && (
        <p className="mt-1.5 text-xs text-warn">
          {t("blocked")}: {view.blocked.map(labelOf).join(", ")}
        </p>
      )}
      {impactKey && <p className="mt-1.5 text-xs leading-relaxed text-fg-2">{t(impactKey)}</p>}
      {view.canApprove && (
        <>
          <p className="mt-1 text-xs text-muted">{t("recovery")}</p>
          <Button
            size="sm"
            variant="outline"
            className="mt-2"
            data-testid="ext-permission-approve"
            disabled={busy}
            onClick={() => void approve()}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t("approve")}
          </Button>
        </>
      )}
      {messages.map((m, i) => (
        <p key={i} className="mt-1 text-xs text-fg-2">
          {m}
        </p>
      ))}
    </section>
  );
}
