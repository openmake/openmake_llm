"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import {
  Library,
  Plus,
  Package,
  Upload,
  Pencil,
  Trash2,
  X,
  Star,
  Cpu,
  Loader2,
  Download,
} from "lucide-react";
import {
  Button,
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  useFocusTrap,
} from "@/components/ui/primitives";
import { RetryButton } from "@/components/ui/retry-button";
import { cn } from "@/lib/utils";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient, csrfHeaders, responseError } from "@/lib/api-client";
import { notify } from "@/lib/toast";
import { CATEGORY_KEYS, type Translate } from "@/lib/skill-categories";
import { extensionWorkspacePath, matchesExtensionSearch } from "@/lib/extensions-workspace";
import type { ExtensionWorkspacePanelProps } from "../../types";
import { SkillRevisionsPanel } from "../components/skill-revisions-panel";
import { useErrorText } from "@/lib/error-text";
import { confirmDialog } from "@/lib/confirm-dialog";

/* ── 카테고리 라벨 (id → i18n 키) ──────────────────────────── */

/* ── 타입 ─────────────────────────────────────────────────── */
interface Skill {
  id: string;
  name: string;
  category: string;
  description: string;
  isSystem: boolean;
  status?: string;
  content?: string;
  createdBy?: string | null;
  /** 확장 번들 설치분이면 그 확장 이름 (draft 화면의 묶음 단위) */
  extensionName?: string;
}

interface ApiSkill {
  id: string;
  name: string;
  description: string;
  category: string;
  status?: string;
  content?: string;
  createdBy?: string | null;
  extensionId?: string;
  extensionName?: string;
}

type SkillsResponse = ApiSuccess<{
  skills: ApiSkill[];
  total: number;
  limit: number;
  offset: number;
}>;

function mapSkill(s: ApiSkill): Skill {
  return {
    id: s.id,
    name: s.name,
    category: s.category || "general",
    description: s.description || "",
    isSystem: !s.createdBy,
    status: s.status,
    content: s.content,
    createdBy: s.createdBy,
    extensionName: s.extensionName,
  };
}

function categoryLabel(t: Translate, id: string): string {
  const key = CATEGORY_KEYS[id];
  if (key) return t(key);
  return id || t("categoryGeneral");
}

const ALL = "all";
const SKILL_PAGE_SIZE = 200;

/* ── 오버레이 모달 컴포넌트 ──────────────────────────────── */
function Modal({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, onClose]);

  // focus trap(F19.8) — Escape 는 위 핸들러가 처리하므로 여기선 트랩·포커스 복귀만
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/40 backdrop-blur-sm"
        onClick={onClose}
      />
      <div ref={trapRef} role="dialog" aria-modal="true" tabIndex={-1} className="outline-none relative z-10 w-full max-w-lg max-h-[90vh] overflow-y-auto mx-4 rounded-lg border border-border bg-app shadow-xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 className="text-sm font-semibold text-fg">{title}</h2>
          <button onClick={onClose} className="text-muted hover:text-fg">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

/* ── 스킬 생성/편집 폼 ───────────────────────────────────── */
function SkillForm({
  initial,
  onClose,
  onSaved,
}: {
  initial?: Skill;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const t = useTranslations("skillLibrary");
  const errorText = useErrorText();
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [content, setContent] = useState(initial?.content ?? "");
  const [category, setCategory] = useState(initial?.category ?? "productivity");
  const [isPublic, setIsPublic] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const isEdit = !!initial;

  async function handleSubmit() {
    if (!name.trim()) { setFormError(t("form.nameRequired")); return; }
    if (!content.trim()) { setFormError(t("form.contentRequired")); return; }
    setSaving(true);
    setFormError(null);
    try {
      if (isEdit) {
        await ApiClient.put(`/api/agents/skills/${initial.id}`, { name: name.trim(), description: description.trim(), content: content.trim(), category, isPublic });
      } else {
        await ApiClient.post("/api/agents/skills", { name: name.trim(), description: description.trim(), content: content.trim(), category, isPublic });
      }
      await onSaved();
    } catch (err) {
      setFormError(t("form.saveFailed", { error: errorText(err, t("serverError")) }));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void handleSubmit(); }} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-xs font-medium text-fg-2">{t("form.nameLabel")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)}
            placeholder={t("form.namePlaceholder")} autoFocus
            className="h-9 w-full rounded-md border border-border bg-surface px-3 text-sm text-fg outline-none focus:border-accent" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-fg-2">{t("form.categoryLabel")}</span>
          <select value={category} onChange={(e) => setCategory(e.target.value)}
            className="h-9 w-full rounded-md border border-border bg-surface px-3 text-sm text-fg outline-none focus:border-accent">
            {Object.entries(CATEGORY_KEYS).map(([k, key]) => (
              <option key={k} value={k}>{t(key)}</option>
            ))}
          </select>
        </label>
        <label className="flex cursor-pointer items-center gap-2 self-end">
          <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)}
            className="h-4 w-4 rounded border-border accent-accent" />
          <span className="text-xs text-fg-2">{t("form.publicLabel")}</span>
        </label>
      </div>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-fg-2">{t("form.descriptionLabel")}</span>
        <input value={description} onChange={(e) => setDescription(e.target.value)}
          placeholder={t("form.descriptionPlaceholder")}
          className="h-9 w-full rounded-md border border-border bg-surface px-3 text-sm text-fg outline-none focus:border-accent" />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-fg-2">{t("form.instructionsLabel")}</span>
        <textarea value={content} onChange={(e) => setContent(e.target.value)}
          rows={5} placeholder={t("form.instructionsPlaceholder")}
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent resize-none" />
      </label>
      {formError && <p className="text-xs text-danger">{formError}</p>}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
        <Button type="submit" disabled={saving}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {isEdit ? t("save") : t("create")}
        </Button>
      </div>
    </form>
  );
}

/* ── 파일 업로드 폼 — 고른 파일은 설치 확인으로 넘긴다 ───── */
function UploadForm({
  onClose,
  onFile,
}: {
  onClose: () => void;
  onFile: (file: { name: string; content: string }) => void;
}) {
  const t = useTranslations("skillLibrary");
  const [file, setFile] = useState<File | null>(null);
  const [failed, setFailed] = useState(false);

  async function next() {
    if (!file) return;
    try {
      onFile({ name: file.name, content: await file.text() });
    } catch {
      setFailed(true);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">{t("upload.hint")}</p>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-fg-2">{t("upload.fileLabel")}</span>
        <input type="file" accept=".skill,.md"
          onChange={(e) => { setFile(e.target.files?.[0] ?? null); setFailed(false); }}
          className="text-sm text-fg-2 file:mr-3 file:rounded-md file:border-0 file:bg-surface-2 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-fg hover:file:bg-surface-3" />
      </label>
      {failed && <p role="alert" className="text-xs text-danger">{t("upload.failed")}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>{t("cancel")}</Button>
        <Button onClick={() => void next()} disabled={!file}>
          <Upload className="h-4 w-4" />
          {t("upload.submit")}
        </Button>
      </div>
    </div>
  );
}

/* ── AI 자동 생성 폼 ─────────────────────────────────────── */
function AutoCreateForm({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const t = useTranslations("skillLibrary");
  const errorText = useErrorText();
  const [purpose, setPurpose] = useState("");
  const [target, setTarget] = useState("");
  const [category, setCategory] = useState("productivity");
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);

  function cleanup() {
    esRef.current?.close();
    esRef.current = null;
  }

  useEffect(() => () => cleanup(), []);

  async function handleGenerate() {
    if (!purpose.trim()) { setFormError(t("auto.purposeRequired")); return; }
    setGenerating(true);
    setFormError(null);
    setProgress(t("auto.requesting"));

    // SSE 방식: fetch + ReadableStream 로 파싱
    try {
      const resp = await fetch("/api/agents/skills/auto-create", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "text/event-stream", ...(await csrfHeaders()) },
        credentials: "include",
        body: JSON.stringify({ purpose: purpose.trim(), target: target.trim() || undefined, category }),
      });

      if (!resp.ok || !resp.body) {
        setFormError(t("failedStatus", { status: resp.status, error: errorText(responseError(resp.status, await resp.json().catch(() => null)), t("serverError")) }));
        setGenerating(false);
        setProgress(null);
        return;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";

        for (const part of parts) {
          const eventLine = part.split("\n").find((l) => l.startsWith("event:"));
          const dataLine = part.split("\n").find((l) => l.startsWith("data:"));
          if (!dataLine) continue;
          const eventName = eventLine ? eventLine.replace("event:", "").trim() : "message";
          const data = dataLine.replace("data:", "").trim();

          try {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            if (eventName === "progress") {
              const phase = (parsed as { phase?: string }).phase;
              setProgress(phase === "llm_call_started" ? t("auto.generating") : t("auto.processing"));
            } else if (eventName === "result") {
              setProgress(t("auto.done"));
              cleanup();
              await onSaved();
              return;
            } else if (eventName === "error") {
              setFormError(errorText(responseError(Number(parsed.status), parsed), t("auto.generateFailed")));
              cleanup();
              setGenerating(false);
              setProgress(null);
              return;
            }
          } catch {
            // JSON 파싱 실패 무시
          }
        }
      }
      await onSaved();
    } catch (err) {
      setFormError(t("requestFailed", { error: errorText(err, t("networkError")) }));
    } finally {
      setGenerating(false);
      setProgress(null);
    }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void handleGenerate(); }} className="space-y-4">
      <p className="text-sm text-muted">{t("auto.hint")}</p>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-fg-2">{t("auto.purposeLabel")}</span>
        <textarea value={purpose} onChange={(e) => setPurpose(e.target.value)}
          rows={3} autoFocus placeholder={t("auto.purposePlaceholder")}
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent resize-none" />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-fg-2">{t("auto.targetLabel")}</span>
          <input value={target} onChange={(e) => setTarget(e.target.value)}
            placeholder={t("auto.targetPlaceholder")}
            className="h-9 w-full rounded-md border border-border bg-surface px-3 text-sm text-fg outline-none focus:border-accent" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-fg-2">{t("form.categoryLabel")}</span>
          <select value={category} onChange={(e) => setCategory(e.target.value)}
            className="h-9 w-full rounded-md border border-border bg-surface px-3 text-sm text-fg outline-none focus:border-accent">
            {Object.entries(CATEGORY_KEYS).map(([k, key]) => (
              <option key={k} value={k}>{t(key)}</option>
            ))}
          </select>
        </label>
      </div>
      {progress && (
        <div className="flex items-center gap-2 text-xs text-accent">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {progress}
        </div>
      )}
      {formError && <p className="text-xs text-danger">{formError}</p>}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="outline" onClick={onClose} disabled={generating}>{t("cancel")}</Button>
        <Button type="submit" disabled={generating}>
          {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Cpu className="h-4 w-4" />}
          {t("auto.submit")}
        </Button>
      </div>
    </form>
  );
}

/* ── 필터 칩 ──────────────────────────────────────────────── */
function FilterChip({ label, count, active, onClick }: { label: string; count: number; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-pill border px-3 py-1 text-xs font-medium transition",
        active ? "border-accent! bg-accent-soft text-accent" : "border-border bg-surface text-fg-2 hover:bg-surface-2",
      )}>
      {label}
      <span className={cn("font-mono", active ? "text-accent" : "text-muted")}>{count}</span>
    </button>
  );
}

/* ── 스킬 카드 ────────────────────────────────────────────── */
function SkillCard({
  skill,
  assigned,
  onEdit,
  onDelete,
  onToggleAssign,
  onExport,
}: {
  skill: Skill;
  assigned: boolean;
  onEdit: (s: Skill) => void;
  onDelete: (s: Skill) => void;
  onToggleAssign: (s: Skill, assigned: boolean) => void;
  onExport: (s: Skill) => void;
}) {
  const t = useTranslations("skillLibrary");
  return (
    <Card className="flex flex-col p-5">
      <div className="mb-3 flex items-center gap-2">
        <div className="grid h-9 w-9 place-items-center rounded-md bg-accent-soft text-accent">
          <Package className="h-4 w-4" />
        </div>
        <Badge tone="neutral">{categoryLabel(t, skill.category)}</Badge>
        {skill.isSystem ? <Badge tone="accent">{t("systemBadge")}</Badge> : <Badge tone="neutral">{t("userBadge")}</Badge>}
      </div>
      <h3 className="mb-1 text-sm font-semibold text-fg">{skill.name}</h3>
      <p className="mb-3 line-clamp-2 flex-1 text-xs leading-relaxed text-muted">{skill.description}</p>
      <div className="flex items-center gap-1.5 border-t border-border pt-3">
        <button
          onClick={() => onToggleAssign(skill, assigned)}
          title={assigned ? t("card.unassignTitle") : t("card.assignTitle")}
          className={cn(
            "flex h-7 w-7 items-center justify-center rounded-md transition",
            assigned ? "text-accent hover:bg-accent-soft" : "text-muted hover:bg-surface-2 hover:text-fg",
          )}>
          <Star className="h-3.5 w-3.5" fill={assigned ? "currentColor" : "none"} />
        </button>
        <button
          onClick={() => onExport(skill)}
          title={t("card.exportTitle")}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition hover:bg-surface-2 hover:text-fg">
          <Download className="h-3.5 w-3.5" />
        </button>
        <div className="flex-1" />
        <button
          onClick={() => onEdit(skill)}
          className="flex h-7 items-center gap-1 rounded-md px-2 text-xs text-fg-2 transition hover:bg-surface-2">
          <Pencil className="h-3 w-3" />{t("edit")}
        </button>
        <button
          onClick={() => onDelete(skill)}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition hover:bg-danger-soft hover:text-danger">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </Card>
  );
}

/* ── 메인 페이지 ──────────────────────────────────────────── */
export function SkillWorkspacePanel({ view, query, itemId, edit, refreshKey, onRefresh, onInstall }: ExtensionWorkspacePanelProps) {
  const t = useTranslations("skillLibrary");
  const errorText = useErrorText();
  const workspaceText = useTranslations("extensionWorkspace");
  const router = useRouter();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [active, setActive] = useState<string>(ALL);
  const [assignedIds, setAssignedIds] = useState<Set<string>>(new Set());

  // 모달 상태
  const [showCreate, setShowCreate] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [showAutoCreate, setShowAutoCreate] = useState(false);
  const [editingSkill, setEditingSkill] = useState<Skill | null>(null);

  const loadSkills = useCallback(async (signal?: AbortSignal) => {
    setLoadFailed(false);
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: String(SKILL_PAGE_SIZE) });
      let offset = 0;
      // A deep link can point to a component outside the first page of the library.
      for (;;) {
        if (offset) params.set("offset", String(offset));
        const res = await ApiClient.get<SkillsResponse>(`/api/agents/skills?${params}`, { signal });
        if (signal?.aborted) return;
        const page = res?.data?.skills ?? [];
        if (!itemId) {
          setSkills(page.map(mapSkill));
          break;
        }
        const match = page.find((skill) => skill.id === itemId);
        offset += page.length;
        if (match || !page.length || offset >= (res?.data?.total ?? offset)) {
          setSkills(match ? [mapSkill(match)] : []);
          break;
        }
      }
    } catch {
      if (!signal?.aborted) setLoadFailed(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [itemId]);

  const loadAssigned = useCallback(async () => {
    try {
      const res = await ApiClient.get<ApiSuccess<ApiSkill[]>>("/api/agents/skills/user-assigned");
      const list = Array.isArray(res?.data) ? res.data : [];
      setAssignedIds(new Set(list.map((s) => s.id)));
    } catch {
      // 무시
    }
  }, []);

  useEffect(() => {
    if (view !== "installed") return;
    const request = new AbortController();
    void loadSkills(request.signal);
    void loadAssigned();
    return () => request.abort();
  }, [loadSkills, loadAssigned, refreshKey, view]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of skills) counts.set(s.category, (counts.get(s.category) || 0) + 1);
    return Array.from(counts.entries()).map(([id, count]) => ({ id, label: categoryLabel(t, id), count }));
  }, [skills, t]);

  const searched = skills.filter((skill) => matchesExtensionSearch(query, skill.name, skill.description, skill.extensionName));
  const filtered = itemId ? skills.filter((skill) => skill.id === itemId) :
    active === ALL ? searched : searched.filter((skill) => skill.category === active);
  const editorSkill = editingSkill ?? (edit && itemId ? filtered[0] : undefined);

  function closeEditor() {
    setEditingSkill(null);
    if (edit) router.replace(extensionWorkspacePath({ type: "skill", item: itemId }), { scroll: false });
  }

  async function handleDelete(skill: Skill) {
    if (!(await confirmDialog({ message: t("deleteConfirm", { name: skill.name }), tone: "danger" }))) return;
    try {
      await ApiClient.del(`/api/agents/skills/${skill.id}`);
      await loadSkills();
    } catch (err) {
      notify({ tone: "error", message: t("deleteFailed"), detail: errorText(err, t("genericError"))});
    }
  }

  async function handleToggleAssign(skill: Skill, currently: boolean) {
    try {
      if (currently) {
        await ApiClient.del(`/api/agents/skills/${skill.id}/user-assign`);
        setAssignedIds((prev) => { const n = new Set(prev); n.delete(skill.id); return n; });
      } else {
        await ApiClient.post(`/api/agents/skills/${skill.id}/user-assign`, {});
        setAssignedIds((prev) => new Set(prev).add(skill.id));
      }
    } catch (err) {
      notify({ tone: "error", message: t("assignFailed"), detail: errorText(err, t("genericError"))});
    }
  }

  function handleExport(skill: Skill) {
    window.open(`/api/agents/skills/${skill.id}/export`, "_blank");
  }

  async function afterSave() {
    setShowCreate(false);
    setShowUpload(false);
    setShowAutoCreate(false);
    closeEditor();
    onRefresh();
  }

  return (
    <>
      <Card>
        <CardHeader><CardTitle>{workspaceText(view === "create" ? "createSkill" : "skill")}</CardTitle></CardHeader>
        <CardContent>
          {view === "create" ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setShowCreate(true)}>
                <Plus className="h-4 w-4" />{t("newButton")}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setShowUpload(true)}>
                <Upload className="h-4 w-4" />{t("uploadButton")}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setShowAutoCreate(true)}>
                <Cpu className="h-4 w-4" />{t("autoButton")}
              </Button>
            </div>
          ) : (
            <>
              {!itemId && categories.length > 0 && (
                <div className="mb-5 flex flex-wrap gap-2">
                  <FilterChip label={t("filterAll")} count={searched.length} active={active === ALL} onClick={() => setActive(ALL)} />
                  {categories.map((c) => (
                    <FilterChip key={c.id} label={c.label} count={searched.filter((skill) => skill.category === c.id).length} active={active === c.id} onClick={() => setActive(c.id)} />
                  ))}
                </div>
              )}
              {loading ? (
                <div className="grid place-items-center py-24 text-center">
                  <Library className="mb-3 h-8 w-8 animate-pulse text-faint" />
                  <p className="text-sm text-muted">{t("loading")}</p>
                </div>
              ) : loadFailed ? (
                <p role="alert" className="text-sm text-danger">
                  {workspaceText("loadFailed")}{" "}
                  <RetryButton plain className="underline" onClick={() => void loadSkills()}>{workspaceText("retry")}</RetryButton>
                </p>
              ) : filtered.length === 0 ? (
                <div className="grid place-items-center py-24 text-center">
                  <Library className="mb-3 h-8 w-8 text-faint" />
                  <p className="text-sm font-medium text-fg-2">{itemId ? workspaceText("itemMissing") : query ? workspaceText("noMatches") : t("emptyTitle")}</p>
                  {!itemId && !query && <p className="mt-1 text-sm text-muted">{t("emptyDesc")}</p>}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {filtered.map((s) => (
                    <SkillCard
                      key={s.id}
                      skill={s}
                      assigned={assignedIds.has(s.id)}
                      onEdit={setEditingSkill}
                      onDelete={handleDelete}
                      onToggleAssign={handleToggleAssign}
                      onExport={handleExport}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* 모달들 */}
      <Modal open={showCreate} onClose={() => setShowCreate(false)} title={t("modal.create")}>
        <SkillForm onClose={() => setShowCreate(false)} onSaved={afterSave} />
      </Modal>

      <Modal open={!!editorSkill} onClose={closeEditor} title={t("modal.edit")}>
        {editorSkill && (
          <>
            <SkillForm initial={editorSkill} onClose={closeEditor} onSaved={afterSave} />
            <SkillRevisionsPanel skillId={editorSkill.id} onRestored={afterSave} />
          </>
        )}
      </Modal>

      <Modal open={showUpload} onClose={() => setShowUpload(false)} title={t("modal.upload")}>
        <UploadForm onClose={() => setShowUpload(false)} onFile={(file) => { setShowUpload(false); onInstall({ file }); }} />
      </Modal>

      <Modal open={showAutoCreate} onClose={() => setShowAutoCreate(false)} title={t("modal.autoCreate")}>
        <AutoCreateForm onClose={() => setShowAutoCreate(false)} onSaved={afterSave} />
      </Modal>

    </>
  );
}
