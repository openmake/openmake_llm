"use client";

/** 작업 템플릿 패널 (Phase 6-1) — 목록 화면의 "템플릿" 탭. 조직 공유(128)는 활성 조직이 있을 때만. */
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { FileStack, Play, Plus, Trash2, Users } from "lucide-react";
import type { ApiSuccess } from "@openmake/shared-types";
import { Button, Card } from "@/components/ui/primitives";
import { ApiClient } from "@/lib/api-client";
import { useErrorText } from "@/lib/error-text";
import { notify } from "@/lib/toast";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";

interface ApiTemplate {
  id: string;
  name: string;
  goal_template: string;
  params?: Array<{ name: string; description?: string; default?: string }> | null;
  max_turns: number;
  /** 조직 공유 대상 (128) — NULL 이면 개인 */
  org_id?: string | null;
  /** 목록 응답 — 본인 소유 여부 (조직 공유분 구분) */
  owned?: boolean;
}
type TemplatesResponse = ApiSuccess<{ templates: ApiTemplate[]; total: number }>;

/** 접기 토글을 붙이는 길이(자) — 3줄(line-clamp-3)을 넘거나 한 줄이라도 길면 */
const TEMPLATE_FOLD_CHARS = 120;
const isMultiline = (text: string): boolean => text.includes("\n") || text.length > TEMPLATE_FOLD_CHARS;

export function TemplatesPanel() {
  const t = useTranslations("agentTasks");
  const errorText = useErrorText();
  const [templates, setTemplates] = useState<ApiTemplate[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await ApiClient.get<TemplatesResponse>("/api/agent-task-templates");
      setTemplates(r?.data?.templates ?? []);
    } catch { /* 401·미배포: 빈 목록 */ }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    try { await fn(); await load(); }
    catch (err) { notify({ tone: "error", message: t("processFailed", { message: errorText(err, t("error"))}) }); }
    finally { setBusy(null); }
  }

  const create = () => run("new", async () => {
    await ApiClient.post("/api/agent-task-templates", { name, goalTemplate: goal });
    setName(""); setGoal(""); setOpen(false);
  });
  const instantiate = (tp: ApiTemplate) => run(tp.id, async () => {
    await ApiClient.post(`/api/agent-task-templates/${tp.id}/instantiate`, {});
    notify({ tone: "success", message: t("templates.started") });
  });
  const remove = (tp: ApiTemplate) => run(tp.id, () => ApiClient.del(`/api/agent-task-templates/${tp.id}`));
  // 조직 공유(128): 활성 조직이 있을 때만 토글 노출. 공유 해제는 orgId:null.
  const activeOrgId = useAppStore((s) => s.auth.currentUser?.activeOrgId ?? null);
  const toggleOrgShare = (tp: ApiTemplate) =>
    run(tp.id, () => ApiClient.patch(`/api/agent-task-templates/${tp.id}/share`, { orgId: tp.org_id ? null : activeOrgId }));

  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
          <FileStack className="h-4 w-4 text-accent" aria-hidden /> {t("templates.title")}
        </h2>
        <Button size="sm" variant="outline" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <Plus className="h-3.5 w-3.5" /> {t("templates.create")}
        </Button>
      </div>
      {open && (
        <div className="mb-3 space-y-2 rounded-md border border-border bg-surface-2 p-3">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("templates.namePlaceholder")}
            aria-label={t("templates.namePlaceholder")}
            className="h-9 w-full rounded-md border border-border-strong bg-surface px-2 text-sm text-fg"
          />
          <textarea
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder={t("templates.goalPlaceholder")}
            aria-label={t("templates.goalPlaceholder")}
            rows={10}
            // 줄바꿈은 그대로 저장된다(서버 sanitize 의 allowNewLines 기본 true) —
            // 여러 줄 목표를 편집할 수 있도록 충분한 높이를 준다.
            className="w-full resize-y whitespace-pre-wrap rounded-md border border-border-strong bg-surface p-2 font-mono text-xs leading-relaxed text-fg"
          />
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted">
              {t("templates.lineCount", { lines: goal ? goal.split("\n").length : 0, chars: goal.length })}
            </span>
            <Button size="sm" disabled={busy === "new" || !name.trim() || !goal.trim()} onClick={create}>
              {t("templates.add")}
            </Button>
          </div>
        </div>
      )}
      {templates.length === 0 ? (
        <p className="text-xs text-muted">{t("templates.empty")}</p>
      ) : (
        <ul className="space-y-2">
          {templates.map((tp) => (
            <li key={tp.id} className="flex items-start justify-between gap-3 rounded-md border border-border bg-surface-2 p-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-fg">
                  {tp.name}
                  {tp.org_id && (
                    <span className="ml-1.5 rounded bg-accent-soft px-1 text-[10px] text-accent">
                      {tp.owned === false ? t("templates.sharedByOther") : t("templates.orgBadge")}
                    </span>
                  )}
                </p>
                {/* goal_template 은 여러 줄이 그대로 저장된다(실측 96줄 사례) — 줄바꿈을 보존하되
                    기본은 3줄로 접고, 넘칠 때만 펼치기 토글을 노출한다. */}
                <pre className={cn("mt-0.5 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-muted", expanded !== tp.id && "line-clamp-3")}>
                  {tp.goal_template}
                </pre>
                {isMultiline(tp.goal_template) && (
                  <button type="button" onClick={() => setExpanded(expanded === tp.id ? null : tp.id)} className="mt-1 text-[11px] text-accent hover:underline">
                    {expanded === tp.id ? t("templates.collapse") : t("templates.expand")}
                  </button>
                )}
              </div>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant="outline" disabled={busy === tp.id} onClick={() => instantiate(tp)} title={t("templates.run")} aria-label={t("templates.run")}>
                  <Play className="h-3.5 w-3.5" />
                </Button>
                {activeOrgId && tp.owned !== false && (
                  <Button size="sm" variant="outline" disabled={busy === tp.id} onClick={() => toggleOrgShare(tp)}
                    title={tp.org_id ? t("templates.unshareOrg") : t("templates.shareOrg")} aria-label={tp.org_id ? t("templates.unshareOrg") : t("templates.shareOrg")}>
                    <Users className={cn("h-3.5 w-3.5", tp.org_id && "text-accent")} />
                  </Button>
                )}
                {tp.owned !== false && (
                  <Button size="sm" variant="outline" disabled={busy === tp.id} onClick={() => remove(tp)} title={t("templates.delete")} aria-label={t("templates.delete")}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
