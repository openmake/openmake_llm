"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { Check, Ellipsis, FolderInput, FolderMinus, Pencil, Trash2 } from "lucide-react";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import type { ConversationFolder } from "@openmake/shared-types";
import type { ConversationRow as ListRow } from "@/lib/conversations-query";
import { cn } from "@/lib/utils";
import { FOCUS_RING, rowClass, rowIconButtonClass, type SidebarSize } from "./styles";

/** "최근 대화" 목록 한 줄 + 서버가 함께 주는 폴더(157) */
export type SidebarConversation = ListRow & { folderId?: string | null };

export function conversationId(row: SidebarConversation): string | undefined {
  return row.id ?? row.sessionId;
}

/**
 * 대화 한 줄 — 제목 단추 + ⋯ 메뉴(이름 바꾸기 · 폴더로 옮기기 · 삭제).
 * 제목 단추를 `li` 의 첫 자식으로 둔다(목록·삭제 시험이 그 자리로 줄을 찾는다).
 * 폴더로 옮기기는 서버가 로그인한 본인 대화에만 허락하므로 `folders` 가 null(게스트)이면 뺀다.
 */
export function ConversationRow({
  row,
  title,
  active,
  size,
  folders,
  onOpen,
  onRename,
  onMove,
  onDelete,
}: {
  row: SidebarConversation;
  title: string;
  active: boolean;
  size: SidebarSize;
  folders: readonly ConversationFolder[] | null;
  onOpen: () => void;
  onRename: (title: string) => Promise<void>;
  onMove: (folderId: string | null) => Promise<void>;
  onDelete: () => void;
}) {
  const t = useTranslations("sidebar");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const titleRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** 키보드로 끝낸 편집은 제목 단추로 포커스를 돌려준다(누른 곳이 따로 있는 blur 는 그대로) */
  const refocusTitle = useRef(false);
  /** 편집 한 번에 저장은 한 번 — Enter 뒤 입력칸이 사라지며 blur 가 또 와도 두 번 보내지 않는다 */
  const finished = useRef(true);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (refocusTitle.current) {
      refocusTitle.current = false;
      titleRef.current?.focus();
    }
  }, [editing]);

  const startRename = () => {
    finished.current = false;
    setDraft(title);
    setEditing(true);
  };
  const finishRename = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    setEditing(false);
    const next = draft.trim();
    if (save && next && next !== title) void onRename(next);
  };
  const onRenameKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // 한글 조합 중 Enter 는 글자 확정이다 — 저장하지 않는다
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      refocusTitle.current = true;
      finishRename(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      refocusTitle.current = true;
      finishRename(false);
    }
  };

  const folderItems: DropdownMenuOption[] = folders
    ? [
        ...(folders.length === 0
          ? [{ id: "none", label: t("rowMenu.noFolders"), isDisabled: true }]
          : folders.map((f) => {
              const here = f.id === row.folderId;
              return {
                id: f.id,
                label: f.name,
                isDisabled: here,
                endContent: here ? <Check className="h-4 w-4" aria-label={t("rowMenu.currentFolder")} /> : undefined,
                onClick: () => void onMove(f.id),
              };
            })),
        ...(row.folderId
          ? [
              { type: "divider" as const },
              { id: "unfile", label: t("rowMenu.removeFromFolder"), icon: <FolderMinus className="h-4 w-4" />, onClick: () => void onMove(null) },
            ]
          : []),
      ]
    : [];

  const items: DropdownMenuOption[] = [
    { id: "rename", label: t("rowMenu.rename"), icon: <Pencil className="h-4 w-4" />, onClick: startRename },
    ...(folders ? [{ id: "move", label: t("rowMenu.moveToFolder"), icon: <FolderInput className="h-4 w-4" />, items: folderItems }] : []),
    { type: "divider" },
    // 행 메뉴 안이라 "삭제" 만으로 대상이 분명하다(메뉴 이름 "{title} 대화 메뉴", 시안 v2 행 메뉴). 확인 창 단추는 무엇을 지우는지 드러나게 "대화 삭제"(deleteChat)
    { id: "delete", label: t("rowMenu.delete"), icon: <Trash2 className="h-4 w-4" />, variant: "destructive", onClick: onDelete },
  ];

  return (
    <li className="group relative flex items-center">
      {editing ? (
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onRenameKey}
          onBlur={() => finishRename(true)}
          aria-label={t("rowMenu.renameLabel")}
          className={cn(
            "w-full min-w-0 rounded-md border border-accent bg-surface px-2.5 text-fg",
            FOCUS_RING,
            size === "drawer" ? "min-h-11 text-[15px]" : "h-8 text-sm pointer-coarse:h-11",
          )}
        />
      ) : (
        <button
          ref={titleRef}
          type="button"
          onClick={onOpen}
          aria-current={active ? "true" : undefined}
          className={cn(rowClass(size, { active, kind: "chat" }), "pr-9")}
        >
          <span className="min-w-0 truncate">{title}</span>
        </button>
      )}
      {!editing && (
        <div className="absolute right-1 top-1/2 -translate-y-1/2">
          <DropdownMenu
            items={items}
            menuWidth={208}
            alignment="end"
            renderTrigger={(props) => (
              <button
                type="button"
                {...props}
                aria-label={t("rowMenu.label", { title })}
                className={cn(
                  rowIconButtonClass(size),
                  // 지나갈 때·포커스·메뉴가 열렸을 때·지금 보는 대화·터치에서 보인다
                  "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100",
                  (active || size === "drawer") && "opacity-100",
                )}
              >
                <Ellipsis className="h-4 w-4" />
              </button>
            )}
          />
        </div>
      )}
    </li>
  );
}
