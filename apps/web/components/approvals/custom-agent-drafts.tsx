"use client";

/**
 * Custom Agent 승인 — 직접 고르지 않고 들어온 에이전트(`user_agents.approval_status='pending'`, 206)의 목록.
 * 설치 화면에서 본인이 고른 에이전트는 그 자리에서 확인을 마쳐 여기 오지 않는다. 조직 배포처럼 확인 없이 들어온 것만 남는다.
 * 외부 저장소의 시스템 프롬프트라 승인 전에 본문을 펼쳐 볼 수 있게 한다.
 *
 * @see app/(workspace)/approvals/page.tsx
 */
import { ApprovalTarget, approvalTargetAnchor } from "@/components/approvals/approval-target";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Bot, Check, X } from "lucide-react";
import { Button, Badge, Card } from "@/components/ui/primitives";
import { ApiClient } from "@/lib/api-client";
import { useErrorText } from "@/lib/error-text";
import { notify } from "@/lib/toast";
import { formatExtensionOrigin } from "@/lib/extension-origin";
import type { ApiSuccess } from "@openmake/shared-types";
import { confirmDialog } from "@/lib/confirm-dialog";

interface ApiPendingUserAgent {
  id: string;
  name: string;
  description: string | null;
  system_prompt: string;
  /** 승인 대기 설치 opt-in 일 때만 온다 — 어느 확장·원본·커밋에서 왔는지 */
  extension_name?: string | null;
  extension_source_url?: string | null;
  extension_source_ref?: string | null;
}
type PendingUserAgentsResponse = ApiSuccess<{ agents: ApiPendingUserAgent[]; total: number }>;

const sourceOf = (d: ApiPendingUserAgent) => formatExtensionOrigin(d.extension_source_url, d.extension_source_ref);

export function CustomAgentDrafts({ onRefreshAction, targetId }: { onRefreshAction?: () => void; targetId?: string }) {
  const t = useTranslations("customAgents");
  const errorText = useErrorText();
  const [drafts, setDrafts] = useState<ApiPendingUserAgent[]>([]);
  const [loading, setLoading] = useState(true);

  const loadDrafts = useCallback(async () => {
    setLoading(true);
    const pending = await ApiClient.get<PendingUserAgentsResponse>("/api/users/me/agents/pending")
      .then((r) => r?.data?.agents ?? []).catch(() => [] as ApiPendingUserAgent[]);
    setDrafts(pending);
    setLoading(false);
  }, []);

  useEffect(() => { void loadDrafts(); }, [loadDrafts]);

  async function handleApprove(d: ApiPendingUserAgent) {
    try {
      await ApiClient.post(`/api/users/me/agents/${encodeURIComponent(d.id)}/approve`, {});
      await loadDrafts();
      onRefreshAction?.();
    } catch (err) {
      notify({ tone: "error", message: t("approveFailed", { error: errorText(err, t("genericError"))}) });
    }
  }

  async function handleReject(d: ApiPendingUserAgent) {
    if (!(await confirmDialog({ message: t("rejectConfirm"), confirmLabel: t("reject"), tone: "danger" }))) return;
    try {
      await ApiClient.post(`/api/users/me/agents/${encodeURIComponent(d.id)}/reject`, {});
      await loadDrafts();
      onRefreshAction?.();
    } catch (err) {
      notify({ tone: "error", message: t("rejectFailed", { error: errorText(err, t("genericError"))}) });
    }
  }

  if (loading) {
    return <p className="py-6 text-center text-sm text-muted">{t("loadingDrafts")}</p>;
  }

  const target = targetId ? <ApprovalTarget target={targetId} listed={drafts.some((row) => row.id === targetId)} /> : null;
  if (drafts.length === 0) {
    return <>
      {target}
      <p className="py-6 text-center text-sm text-muted">{t("noDraftsTitle")}</p>
    </>;
  }

  return (
    <div className="space-y-3">
      {target}
      {drafts.map((d) => (
        <Card key={d.id} id={d.id === targetId ? approvalTargetAnchor(d.id) : undefined} tabIndex={d.id === targetId ? -1 : undefined} className="p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="mb-1 flex items-center gap-2">
                <Badge tone="warn">Draft</Badge>
                <Bot className="h-3.5 w-3.5 text-faint" />
                {d.extension_name && <Badge tone="neutral">{d.extension_name}</Badge>}
              </div>
              <h3 className="text-sm font-semibold text-fg">{d.name}</h3>
              {d.description && (
                <p className="mt-1 line-clamp-2 text-xs text-muted">{d.description}</p>
              )}
              {sourceOf(d) && (
                <p className="mt-1 truncate font-mono text-xs text-muted" title={d.extension_source_url ?? undefined}>
                  {t("agentOrigin", { source: sourceOf(d) ?? "" })}
                </p>
              )}
              {d.system_prompt && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-accent">{t("viewSystemPrompt")}</summary>
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-surface-2 p-2 text-xs text-fg">{d.system_prompt}</pre>
                </details>
              )}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button size="sm" onClick={() => void handleApprove(d)}>
                <Check className="h-3.5 w-3.5" />{t("approve")}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void handleReject(d)}>
                <X className="h-3.5 w-3.5" />{t("reject")}
              </Button>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}
