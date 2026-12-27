"use client";

/**
 * 조직 확장 배포 모드·그룹 패널 (마켓플레이스 계획 v3.7 §8-1).
 * 조직 공개 확장마다 배포 기본값(default_off·default_on·required)과 그룹별 덮어쓰기를 고르고, 조직 내 그룹·멤버를 관리한다.
 * 해석(그룹 덮어쓰기 > 기본값, 여러 그룹이면 가장 강한 값)은 서버(config/extension-org-deployment)가 한다.
 * 조직 owner/admin·시스템 admin 이 전용 화면에서 편집한다.
 */
import { useCallback, useEffect, useState } from "react";
import NextLink from "next/link";
import { Link } from "@astryxdesign/core/Link";
import { useTranslations } from "next-intl";
import { Plus, Trash2, X } from "lucide-react";
import { Badge, Button, Card, CardContent, PageBody, PageFrame, PageHeader, Table, Th, Td } from "@/components/ui/primitives";
import { RetryButton } from "@/components/ui/retry-button";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient, ApiError } from "@/lib/api-client";
import { versionLabel } from "@/lib/install-plan";
import { useErrorText } from "@/lib/error-text";
import { confirmDialog } from "@/lib/confirm-dialog";

type Mode = "default_off" | "default_on" | "required";
const MODES: Mode[] = ["default_off", "default_on", "required"];

interface Item {
  extension_id: string;
  name: string;
  version: string;
  description: string | null;
  mode: Mode;
  group_modes: Record<string, Mode>;
  installed_count: number;
}
interface Group { id: string; name: string; member_ids: string[] }
interface MemberOption { userId: string; label: string }

const inputCls = "h-9 w-full rounded-md border border-border bg-surface-2 px-2 text-sm text-fg focus:border-accent focus:outline-none";
const selectCls = "h-8 rounded-md border border-border bg-surface-2 px-2 text-xs text-fg focus:border-accent focus:outline-none disabled:opacity-50";

export function OrganizationExtensionsScreen({ orgId }: { orgId: string }) {
  const t = useTranslations("orgExtensionDeployments");
  return (
    // 쪽 틀 wide(1120) — 배포 표 · 그룹 표가 좁아지지 않게.
    <PageFrame width="wide">
      <PageHeader title={t("title")} actions={<Link as={NextLink} href="/settings?tab=general">{t("organizationSettings")}</Link>} />
      <PageBody>
        <Card>
          <CardContent><OrgExtensionDeploymentsPanel orgId={orgId} /></CardContent>
        </Card>
      </PageBody>
    </PageFrame>
  );
}

function OrgExtensionDeploymentsPanel({ orgId }: { orgId: string }) {
  const t = useTranslations("orgExtensionDeployments");
  const errorText = useErrorText();
  const [items, setItems] = useState<Item[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [orgMembers, setOrgMembers] = useState<MemberOption[]>([]);
  const [availability, setAvailability] = useState<"loading" | "ready" | "unavailable" | "failed">("loading");
  const [organizationName, setOrganizationName] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [newGroup, setNewGroup] = useState("");
  const [error, setError] = useState<string | null>(null);

  const base = `/api/organizations/${encodeURIComponent(orgId)}`;
  const load = useCallback(async () => {
    try {
      const r = await ApiClient.get<ApiSuccess<{ organization?: { name: string }; items: Item[]; groups: Group[]; members?: Array<{ user_id: string; username: string }> }>>(`${base}/extension-deployments`);
      setItems(r?.data?.items ?? []);
      setGroups(r?.data?.groups ?? []);
      setOrgMembers((r?.data?.members ?? []).map((m) => ({ userId: m.user_id, label: m.username })));
      setOrganizationName(r.data?.organization?.name);
      setAvailability("ready");
    } catch (e) {
      setAvailability(e instanceof ApiError && (e.status === 404 || e.status === 403) ? "unavailable" : "failed");
    }
  }, [base]);
  useEffect(() => { void load(); }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null);
    try { await fn(); await load(); }
    catch (e) { setError(t("saveFailed", { error: errorText(e, String(e)) })); }
    finally { setBusy(false); }
  }

  if (availability === "loading") return <p role="status" className="text-sm text-muted">{t("loading")}</p>;
  if (availability === "unavailable") return <p role="status" className="text-sm text-muted">{t("unavailable")}</p>;
  if (availability === "failed") return (
    <div className="space-y-3">
      <p role="alert" className="text-sm text-danger">{t("loadFailed")}</p>
      <RetryButton variant="outline" size="sm" onClick={() => void load()}>{t("retry")}</RetryButton>
    </div>
  );

  const members = orgMembers;
  const label = (userId: string) => members.find((m) => m.userId === userId)?.label ?? userId;
  const modeLabel = (m: Mode) => t(`modes.${m}`);

  return (
    <div className="space-y-4" data-testid="org-extension-deployments">
      {organizationName && <h2 className="text-base font-semibold text-fg">{organizationName}</h2>}
      <p className="text-[11px] text-muted">{t("description")}</p>
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}

      <div className="rounded-md border border-line p-3">
        <p className="mb-2 text-xs font-medium text-fg">{t("groupsTitle")}</p>
        <div className="mb-2 flex flex-col gap-2 sm:flex-row">
          <input className={inputCls} value={newGroup} onChange={(e) => setNewGroup(e.target.value)} placeholder={t("groupNamePlaceholder")} aria-label={t("groupNamePlaceholder")} maxLength={100} />
          <Button size="sm" disabled={busy || !newGroup.trim()} onClick={() => void run(async () => { await ApiClient.post(`${base}/groups`, { name: newGroup.trim() }); setNewGroup(""); })}>
            <Plus className="h-3.5 w-3.5" /> {t("addGroup")}
          </Button>
        </div>
        {groups.length === 0 ? <p className="text-xs text-muted">{t("noGroups")}</p> : (
          <ul className="space-y-2">
            {groups.map((g) => (
              <li key={g.id} className="rounded bg-bg-1 p-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-xs font-medium text-fg">{g.name} <span className="text-muted">· {t("memberCount", { count: g.member_ids.length })}</span></p>
                  <Button size="sm" variant="ghost" aria-label={t("deleteGroup")} disabled={busy}
                    onClick={() => void (async () => { if (await confirmDialog({ message: t("deleteGroupConfirm", { name: g.name }), confirmLabel: t("deleteGroup"), tone: "danger" })) void run(() => ApiClient.del(`${base}/groups/${g.id}`)); })()}>
                    <Trash2 className="h-3.5 w-3.5 text-danger" />
                  </Button>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {g.member_ids.map((uid) => (
                    <span key={uid} className="inline-flex items-center gap-1 rounded border border-line px-1.5 py-0.5 text-[11px] text-fg">
                      {label(uid)}
                      <button type="button" aria-label={t("removeGroupMember")} disabled={busy} className="disabled:opacity-50"
                        onClick={() => void run(() => ApiClient.del(`${base}/groups/${g.id}/members/${encodeURIComponent(uid)}`))}>
                        <X className="h-3 w-3 text-muted" />
                      </button>
                    </span>
                  ))}
                  <select className={selectCls} value="" disabled={busy} aria-label={t("addGroupMember")}
                    onChange={(e) => { const uid = e.target.value; if (uid) void run(() => ApiClient.put(`${base}/groups/${g.id}/members/${encodeURIComponent(uid)}`, {})); }}>
                    <option value="">{t("addGroupMember")}</option>
                    {members.filter((m) => !g.member_ids.includes(m.userId)).map((m) => <option key={m.userId} value={m.userId}>{m.label}</option>)}
                  </select>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <p className="mb-2 text-xs font-medium text-fg">{t("itemsTitle")}</p>
        {items.length === 0 ? <p className="text-xs text-muted">{t("noItems")}</p> : (
          <div className="overflow-x-auto">
            <Table>
              <thead>
                <tr>
                  <Th>{t("item")}</Th>
                  <Th>{t("defaultMode")}</Th>
                  {groups.map((g) => <Th key={g.id}>{g.name}</Th>)}
                  <Th>{t("installed")}</Th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.extension_id}>
                    <Td>
                      <span className="text-sm text-fg">{it.name}</span> {versionLabel(it.version) && <span className="font-mono text-[11px] text-muted">v{it.version}</span>}
                      {it.mode !== "default_off" && <Badge tone="accent">{modeLabel(it.mode)}</Badge>}
                    </Td>
                    <Td>
                      <select className={selectCls} value={it.mode} disabled={busy} aria-label={t("defaultModeAria", { name: it.name })}
                        onChange={(e) => void run(() => ApiClient.put(`${base}/extension-deployments/${it.extension_id}`, { mode: e.target.value }))}>
                        {MODES.map((m) => <option key={m} value={m}>{modeLabel(m)}</option>)}
                      </select>
                    </Td>
                    {groups.map((g) => (
                      <Td key={g.id}>
                        <select className={selectCls} value={it.group_modes[g.id] ?? ""} disabled={busy} aria-label={t("groupModeAria", { name: it.name, group: g.name })}
                          onChange={(e) => void run(() => ApiClient.put(`${base}/extension-deployments/${it.extension_id}/groups/${g.id}`, { mode: e.target.value || null }))}>
                          <option value="">{t("inherit")}</option>
                          {MODES.map((m) => <option key={m} value={m}>{modeLabel(m)}</option>)}
                        </select>
                      </Td>
                    ))}
                    <Td><span className="text-xs text-muted">{it.installed_count}</span></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
        <p className="mt-2 text-[11px] text-muted">{t("ruleHint")}</p>
      </div>
    </div>
  );
}
