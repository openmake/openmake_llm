"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Download, Loader2, Upload } from "lucide-react";
import type { ApiSuccess } from "@openmake/shared-types";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { ApiClient } from "@/lib/api-client";
import { useErrorText } from "@/lib/error-text";
import { confirmDialog } from "@/lib/confirm-dialog";

export function ConfigTransfer() {
  const t = useTranslations("adminOrganizations");
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [pending, setPending] = useState<unknown | null>(null);

  async function exportConfig() {
    setBusy(true);
    try { await ApiClient.download("/api/admin/config/export", `openmake-config-${new Date().toISOString().slice(0, 10)}.json`); }
    catch (e) { setResult(errorText(e, String(e))); }
    finally { setBusy(false); }
  }
  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true); setResult(null); setPending(null);
    try {
      const text = await file.text();
      const config = JSON.parse(text) as unknown;
      const r = await ApiClient.post<ApiSuccess<{ applied: boolean; problems: string[]; summary: Record<string, number> }>>("/api/admin/config/import", { config, apply: false });
      const d = r?.data;
      if (!d) throw new Error("empty");
      if (d.problems.length > 0) setResult(t("importProblems", { count: d.problems.length }) + "\n" + d.problems.join("\n"));
      else { setPending(config); setResult(t("importDryRun", { ...d.summary })); }
    } catch (e) { setResult(errorText(e, String(e))); }
    finally { setBusy(false); }
  }
  async function apply() {
    if (!pending || !(await confirmDialog({ message: t("importConfirm"), confirmLabel: t("importApply"), tone: "danger" }))) return;
    setBusy(true);
    try {
      const r = await ApiClient.post<ApiSuccess<{ applied: boolean; summary: Record<string, number> }>>("/api/admin/config/import", { config: pending, apply: true });
      setResult(t("importApplied", { ...(r?.data?.summary ?? {}) })); setPending(null);
    } catch (e) { setResult(errorText(e, String(e))); }
    finally { setBusy(false); }
  }

  return (
    <Card id="configuration-transfer">
      <CardHeader><CardTitle>{t("configTitle")}</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted">{t("configDescription")}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void exportConfig()}><Download className="h-3.5 w-3.5" /> {t("export")}</Button>
          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 text-xs text-fg hover:bg-surface-2 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
            <Upload className="h-3.5 w-3.5" /> {t("importPick")}
            <input type="file" accept="application/json" className="hidden" disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} />
          </label>
          {pending !== null && <Button size="sm" disabled={busy} onClick={() => void apply()}>{t("importApply")}</Button>}
          {busy && <Loader2 className="h-4 w-4 animate-spin text-muted" />}
        </div>
        {result && <pre className="whitespace-pre-wrap rounded bg-bg-1 p-2 text-[11px] text-muted">{result}</pre>}
      </CardContent>
    </Card>
  );
}
