"use client";

/**
 * 히스토리 폴더 레일 (F19.5) — 전체·미분류·폴더 목록(세션 수)·새 폴더·이름 변경·삭제.
 * 태그 칩은 목록 위 거르개 줄(시안 v2)에 있다. 선택은 부모가 서버 필터(?folderId=·?tag=)로 조회한다.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Folder, FolderPlus, Inbox, Layers, Pencil, Trash2, Check, X } from "lucide-react";
import type { ConversationFolder } from "@openmake/shared-types";
import { cn } from "@/lib/utils";
import { useErrorText } from "@/lib/error-text";

export interface HistoryFilter {
  /** 폴더 id 또는 'none'(미분류). 없으면 전체 */
  folderId?: string;
  tag?: string;
}

const inputCls = "h-8 w-full rounded-md border border-border bg-surface-2 px-2 text-sm text-fg focus:border-accent focus:outline-none";

export function FolderRail({
  folders,
  filter,
  onFilter,
  onCreate,
  onRename,
  onDelete,
  creating,
  onCreatingChange: setCreating,
}: {
  folders: ConversationFolder[];
  filter: HistoryFilter;
  onFilter: (f: HistoryFilter) => void;
  onCreate: (name: string) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  onDelete: (folder: ConversationFolder) => Promise<void>;
  /** 새 폴더 입력 줄 — 쪽 머리의 "새 폴더" 단추(시안 v2 .x-ph1 .r)도 같은 줄을 연다 */
  creating: boolean;
  onCreatingChange: (creating: boolean) => void;
}) {
  const t = useTranslations("history.folders");
  const errorText = useErrorText();
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submitCreate = async () => {
    const name = newName.trim();
    if (!name) return;
    setError(null);
    try {
      await onCreate(name);
      setNewName("");
      setCreating(false);
    } catch (e) {
      setError(errorText(e, t("error")));
    }
  };

  const submitRename = async (id: string) => {
    const name = editName.trim();
    if (!name) return;
    setError(null);
    try {
      await onRename(id, name);
      setEditingId(null);
    } catch (e) {
      setError(errorText(e, t("error")));
    }
  };

  /* 시안 .x-row — 고른 줄은 표면색 + 안쪽 테두리(강조색 채움 대신) */
  const item = (active: boolean) =>
    cn(
      "flex h-[34px] w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition",
      active
        ? "bg-surface font-medium text-fg shadow-[inset_0_0_0_1px_var(--border),var(--sh-1)]"
        : "text-fg-2 hover:bg-surface-2 hover:text-fg",
    );
  const icon = (active: boolean) => cn("h-4 w-4 flex-shrink-0", active ? "text-fg" : "text-muted");
  const allActive = !filter.folderId && !filter.tag;

  return (
    <nav aria-label={t("railFolders")} className="space-y-3">
      <div className="space-y-0.5">
        <button type="button" className={item(allActive)} onClick={() => onFilter({})} aria-pressed={allActive}>
          <Layers className={icon(allActive)} /> {t("all")}
        </button>
        <button type="button" className={item(filter.folderId === "none")} onClick={() => onFilter({ ...filter, folderId: "none" })} aria-pressed={filter.folderId === "none"}>
          <Inbox className={icon(filter.folderId === "none")} /> {t("unfiled")}
        </button>
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between pl-2.5">
          <h2 className="text-xs font-medium text-muted">{t("heading")}</h2>
          <button type="button" onClick={() => setCreating(!creating)} aria-label={t("create")} className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-fg">
            <FolderPlus className="h-4 w-4" />
          </button>
        </div>
        {creating && (
          <form className="mb-2 flex gap-1 px-1" onSubmit={(e) => { e.preventDefault(); void submitCreate(); }}>
            <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={64} placeholder={t("namePlaceholder")} aria-label={t("namePlaceholder")} className={inputCls} />
            <button type="submit" aria-label={t("save")} className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-md text-accent hover:bg-surface-2"><Check className="h-4 w-4" /></button>
          </form>
        )}
        {error && <p role="alert" className="mb-1 px-2 text-xs text-danger">{error}</p>}
        {folders.length === 0 && !creating && <p className="px-2 text-xs text-muted">{t("empty")}</p>}
        <ul className="space-y-0.5">
          {folders.map((f) => (
            <li key={f.id} className="group relative">
              {editingId === f.id ? (
                <form className="flex gap-1 px-1" onSubmit={(e) => { e.preventDefault(); void submitRename(f.id); }}>
                  <input autoFocus value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={64} aria-label={t("rename")} className={inputCls} />
                  <button type="submit" aria-label={t("save")} className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-md text-accent hover:bg-surface-2"><Check className="h-4 w-4" /></button>
                  <button type="button" onClick={() => setEditingId(null)} aria-label={t("cancel")} className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-md text-muted hover:bg-surface-2"><X className="h-4 w-4" /></button>
                </form>
              ) : (
                <>
                  {/* 줄 단추가 레일 폭을 다 쓴다 — 개수는 오른쪽 끝(시안 .x-row .r · 12px).
                      이름 바꾸기 · 지우기는 줄 오른쪽 위에 겹쳐 두고, 마우스를 올리거나 줄 안에 포커스가 있을 때만 보이고 눌린다 */}
                  <button type="button" className={item(filter.folderId === f.id)} onClick={() => onFilter({ ...filter, folderId: f.id })} aria-pressed={filter.folderId === f.id}>
                    <Folder className={icon(filter.folderId === f.id)} />
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    <span className="text-xs font-normal tabular-nums text-muted">{f.sessionCount}</span>
                  </button>
                  <div
                    data-folder-actions=""
                    className="pointer-events-none absolute inset-y-0 right-0 flex items-center rounded-md bg-surface-2 pl-1 opacity-0 transition group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
                  >
                    <button type="button" onClick={() => { setEditingId(f.id); setEditName(f.name); }} aria-label={t("renameAria", { name: f.name })} className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-fg"><Pencil className="h-3.5 w-3.5" /></button>
                    <button type="button" onClick={() => void onDelete(f)} aria-label={t("deleteAria", { name: f.name })} className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-danger"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
