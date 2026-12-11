"use client";

/**
 * 마켓플레이스 게시 (내부) — 내가 만든 스킬·Custom Agent·MCP 설정을 플러그인으로 묶어
 * **이 배포의 갤러리**에 올린다. GitHub 로 나가지 않는다(2026-08-25 사용자 결정: openmake_llm 에만 설치).
 * 확장에서 설치된 것은 후보에서 빠진다(상류가 따로 있음).
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { UploadCloud, Loader2, Check } from "lucide-react";
import { Button, Card, CardHeader, CardTitle, CardContent, Input } from "@/components/ui/primitives";
import { ApiClient } from "@/lib/api-client";
import type { ApiSuccess } from "@openmake/shared-types";
import { useErrorText } from "@/lib/error-text";

interface Candidates {
  skills: { id: string; name: string; description: string | null; category: string | null }[];
  agents: { id: string; name: string; description: string | null }[];
  mcpServers: { id: string; name: string; transport_type: string; env_keys: string[] }[];
}
interface PublishResult { bundleId: string; extensionId: string | null; visibility: string; plugin: string; files: string[]; missing: { skills: string[]; agents: string[]; mcpServers: string[] } }

export function MarketplacePublishSection({ onPublishedAction }: { onPublishedAction?: () => void }) {
  const t = useTranslations("marketplacePublish");
  const errorText = useErrorText();
  const [cands, setCands] = useState<Candidates | null>(null);
  const [sel, setSel] = useState<{ skills: Set<string>; agents: Set<string>; mcp: Set<string> }>({ skills: new Set(), agents: new Set(), mcp: new Set() });
  const [pluginName, setPluginName] = useState("");
  const [description, setDescription] = useState("");
  const [shared, setShared] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PublishResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await ApiClient.get<ApiSuccess<Candidates>>("/api/marketplace/publish/candidates");
      setCands(r.data);
    } catch { setCands({ skills: [], agents: [], mcpServers: [] }); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const toggle = (kind: "skills" | "agents" | "mcp", id: string) =>
    setSel((p) => { const n = new Set(p[kind]); if (n.has(id)) n.delete(id); else n.add(id); return { ...p, [kind]: n }; });
  const total = sel.skills.size + sel.agents.size + sel.mcp.size;

  async function publish() {
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await ApiClient.post<ApiSuccess<PublishResult>>("/api/marketplace/publish", {
        pluginName: pluginName.trim(), description: description.trim() || undefined,
        skillIds: [...sel.skills], agentIds: [...sel.agents], mcpServerIds: [...sel.mcp],
        visibility: shared ? "shared" : "private",
      });
      setResult(r.data);
      onPublishedAction?.();
    } catch (e) { setError(errorText(e, String(e))); }
    finally { setBusy(false); }
  }

  if (!cands) return null;
  const list = <T extends { id: string; name: string }>(kind: "skills" | "agents" | "mcp", items: T[], label: string, extra?: (x: T) => string) => (
    <div>
      <p className="mb-1 text-xs font-medium text-muted">{label} ({items.length})</p>
      {items.length === 0 ? <p className="text-xs text-faint">{t("none")}</p> : (
        <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-2">
          {items.map((x) => (
            <li key={x.id}>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-fg">
                <input type="checkbox" checked={sel[kind].has(x.id)} onChange={() => toggle(kind, x.id)} />
                {/* 좁은 폭(sm 미만)에서는 이름이 두 줄까지 보이고 부가 정보는 다음 줄(오른쪽)로 — 이름이 체크 상자 아래로 떨어지지 않게
                    이름·부가 정보만 한 덩어리로 줄바꿈한다. sm 이상은 종전 한 줄 말줄임 그대로 */}
                <span className="flex min-w-0 flex-1 items-center gap-2 max-sm:flex-wrap max-sm:gap-y-0.5">
                  <span className="max-sm:line-clamp-2 max-sm:break-words sm:truncate">{x.name}</span>
                  {extra && <span className="ml-auto text-xs text-faint">{extra(x)}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><UploadCloud className="h-4 w-4 text-accent" />{t("title")}</CardTitle>
        <p className="mt-0.5 text-xs text-muted">{t("description")}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Input value={pluginName} onChange={(e) => setPluginName(e.target.value)} placeholder={t("namePlaceholder")} />
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("descPlaceholder")} />
        </div>
        {/* grid-cols-1(= minmax(0,1fr)) — 암묵 열(auto)이면 좁은 폭에서 가장 긴 이름 폭만큼 열이 커져 목록이 카드 밖으로 넘쳤다 */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {list("skills", cands.skills, t("skills"), (s) => s.category ?? "")}
          {list("agents", cands.agents, t("agents"))}
          {list("mcp", cands.mcpServers, t("mcp"), (m) => m.env_keys.length ? t("envPlaceholders", { n: m.env_keys.length }) : m.transport_type)}
        </div>
        <p className="text-xs text-muted">{t("secretNote")}</p>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-fg">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />
            {t("shareToGallery")}
          </label>
          <Button size="sm" disabled={busy || total === 0 || !pluginName.trim()} onClick={() => void publish()}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
            {t("publish", { n: total })}
          </Button>
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
        {result && (
          <div className="rounded-md border border-success/40 bg-success-soft p-3 text-sm">
            <p className="inline-flex items-center gap-1 font-medium text-fg"><Check className="h-3.5 w-3.5 text-success" />{t(result.visibility === "shared" ? "publishedShared" : "publishedPrivate", { name: result.plugin })}</p>
            <p className="mt-1 text-xs text-muted">{t("publishedDetail", { files: result.files.length })}</p>
            {(result.missing.skills.length + result.missing.agents.length + result.missing.mcpServers.length) > 0 && (
              <p className="mt-1 text-xs text-warn">{t("missing")}</p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
