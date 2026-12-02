"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge, Button } from "@/components/ui/primitives";
import { reconnectInstall, startServerSignIn } from "@/lib/install-api";
import {
  canReconnect,
  installFailure,
  versionLabel,
  type AppliedPlan,
  type ConnectionState,
  type InstallConnection,
  type InstallFailure,
  type InstalledItem,
} from "@/lib/install-plan";
import { InstallResultAgentLink } from "./install-result-agent-link";
import { FailureBox, NoticeList } from "./install-messages";
import { useConnectionPolling } from "./use-connection-polling";

const STATE_TONE: Record<ConnectionState, "success" | "accent" | "danger" | "warn" | "neutral"> = {
  connected: "success",
  connecting: "accent",
  failed: "danger",
  needs_sign_in: "warn",
  off: "neutral",
  disabled: "neutral",
};

/** 연결하지 못한 사유 — 아는 코드는 화면 언어로, 서버가 남긴 원문은 그 아래 */
function ConnectionFailure({ errorCode, error }: Pick<InstallConnection, "errorCode" | "error">) {
  const t = useTranslations("install.connection");
  const known = errorCode !== undefined && errorCode !== "unknown" && t.has(`reason.${errorCode}`);
  if (!known) return <p className="mt-1 break-words text-xs text-danger">{error || t("failedUnknown")}</p>;
  return (
    <>
      <p className="mt-1 break-words text-xs text-danger">{t(`reason.${errorCode}`)}</p>
      {error && <p className="mt-0.5 break-all font-mono text-[11px] text-muted">{error}</p>}
    </>
  );
}

function ConnectionRow({ connection: c, busy, onSignIn }: { connection: InstallConnection; busy: boolean; onSignIn: (c: InstallConnection) => void }) {
  const t = useTranslations("install.connection");
  return (
    <li className="px-3.5 py-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="min-w-0 break-all text-sm font-medium text-fg">{c.name}</span>
        <Badge tone={STATE_TONE[c.state]}>
          {c.state === "connecting" && <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />}
          {t(`state.${c.state}`)}
        </Badge>
        {c.state === "connected" && c.toolCount !== undefined && <span className="text-xs text-muted">{t("tools", { count: c.toolCount })}</span>}
        {c.state === "needs_sign_in" && c.signInPath && (
          <Button type="button" variant="outline" size="sm" className="ml-auto" disabled={busy} onClick={() => onSignIn(c)}>
            {t("signIn")}
          </Button>
        )}
      </div>
      {c.state === "failed" && <ConnectionFailure errorCode={c.errorCode} error={c.error} />}
      {c.state === "off" && <p className="mt-1 text-xs text-muted">{t("offHint")}</p>}
      {c.state === "disabled" && (
        <p className="mt-1 text-xs text-muted">
          {t("disabledHint")}{" "}
          {c.managePath && (
            <Link href={c.managePath} className="font-medium text-accent hover:underline">
              {t("manage")}
            </Link>
          )}
        </p>
      )}
    </li>
  );
}

function ItemList({ label, items, hint, showChange, renderItem }: { label: string; items: readonly InstalledItem[]; hint: ReactNode; showChange: boolean; renderItem?: (id: string, label: string) => ReactNode }) {
  const t = useTranslations("install.component");
  if (items.length === 0) return null;
  return (
    <div>
      <h4 className="text-sm font-semibold text-fg">
        {label} <span className="text-xs font-normal text-muted">{items.length}</span>
      </h4>
      <p className="mt-0.5 break-words text-sm text-fg-2">
        {items.map((i, index) => {
          const name = showChange ? `${i.name} (${t(`change.${i.change}`)})` : i.name;
          return <span key={i.id}>{index > 0 && ", "}{renderItem?.(i.id, name) ?? name}</span>;
        })}
      </p>
      <p className="mt-0.5 text-xs text-muted">{hint}</p>
    </div>
  );
}

/** 설치 결과 — 저장된 것과 MCP 서버의 연결 상태 */
export function InstallResult({
  plan,
  closeLabel,
  onPlan,
  onClose,
}: {
  plan: AppliedPlan;
  closeLabel: string;
  onPlan: (plan: AppliedPlan) => void;
  onClose: () => void;
}) {
  const t = useTranslations("install");
  const { result, connections } = plan;
  const { stalled, resume } = useConnectionPolling(plan, onPlan);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<InstallFailure | null>(null);
  const showChange = result.mode !== "install";

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailure(null);
    try {
      await work();
    } catch (e) {
      setFailure(installFailure(e));
    } finally {
      setBusy(false);
    }
  };
  const reconnect = () =>
    attempt(async () => {
      onPlan(await reconnectInstall(plan.id));
      resume();
    });
  const signIn = (c: InstallConnection) =>
    attempt(async () => {
      const url = c.signInPath ? await startServerSignIn(c.signInPath) : null;
      if (url) {
        window.location.assign(url);
        return;
      }
      // 이미 로그인돼 있다 — 연결만 다시 한다
      onPlan(await reconnectInstall(plan.id));
      resume();
    });

  return (
    <div className="space-y-4">
      <div role="status" className="flex items-start gap-2">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
        <div className="min-w-0">
          <p className="break-words text-base font-semibold text-fg">
            {t(`done.${result.mode}`, { name: result.name })}{" "}
            <span className="font-mono text-xs font-normal text-muted">{versionLabel(result.version)}</span>
          </p>
          <p className="mt-0.5 break-all font-mono text-xs text-muted">{plan.address}</p>
        </div>
      </div>

      <ItemList label={t("kinds.skill")} items={result.skills} hint={t("use.skill")} showChange={showChange} />
      <ItemList
        label={t("kinds.agent")}
        items={result.agents}
        hint={t("use.agent")}
        renderItem={(id, label) => <InstallResultAgentLink planId={plan.id} agentId={id} label={label} />}
        showChange={showChange}
      />
      {result.mcpServers.length > 0 && (
        <div>
          <h4 className="mb-1.5 text-sm font-semibold text-fg">
            {t("kinds.mcp")} <span className="text-xs font-normal text-muted">{result.mcpServers.length}</span>
          </h4>
          {connections.length > 0 ? (
            <ul aria-live="polite" className="divide-y divide-border rounded-lg border border-border">
              {connections.map((c) => (
                <ConnectionRow key={c.id} connection={c} busy={busy} onSignIn={signIn} />
              ))}
            </ul>
          ) : (
            <p className="break-words text-sm text-fg-2">{result.mcpServers.map((s) => s.name).join(", ")}</p>
          )}
          <p className="mt-1 text-xs text-muted">{stalled ? t("connection.stalled") : t("use.mcp")}</p>
        </div>
      )}

      {result.removed.length > 0 && (
        <p className="text-xs text-fg-2">{t("removed", { names: result.removed.map((r) => r.name).join(", ") })}</p>
      )}
      <NoticeList notices={result.notices} />
      {failure && <FailureBox failure={failure} />}

      <div className="flex flex-wrap justify-end gap-2">
        {stalled && (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={resume}>
            {t("connection.checkAgain")}
          </Button>
        )}
        {canReconnect(connections) && (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={reconnect}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            {t("connection.reconnect")}
          </Button>
        )}
        <Button type="button" size="sm" onClick={onClose}>
          {closeLabel}
        </Button>
      </div>
    </div>
  );
}
