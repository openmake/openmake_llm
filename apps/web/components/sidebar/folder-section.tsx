"use client";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { ConversationFolderColor } from "@openmake/config";
import type { ApiSuccess, ConversationFolder } from "@openmake/shared-types";
import { FolderColorPicker, FolderMark } from "@/components/folder-color";
import { ApiClient } from "@/lib/api-client";
import { describeRequestFailure, requestFailureText } from "@/lib/request-failure";
import { conversationsQueryKey } from "@/lib/conversations-query";
import { CONVERSATION_FOLDER_NAME_MAX_CHARS, SIDEBAR_FOLDER_PREVIEW_LIMIT } from "@/lib/constants/sidebar";
import { cn } from "@/lib/utils";
import type { SidebarConversation } from "./conversation-row";
import { FOCUS_RING, groupHeaderClass, rowClass, rowIconButtonClass, rowIconClass, type SidebarSize } from "./styles";

/** 사이드바 폴더 목록 질의 키 — 대화를 옮기거나 지우면 개수가 바뀌므로 함께 무효화한다 */
export function foldersQueryKey(userId: string | null | undefined): readonly [string, string] {
  return ["chat-folders", userId ?? "guest"];
}

/**
 * 한 폴더 안의 대화 — "최근 대화" 키 아래에 둔다. 답변이 끝나거나 대화를 지워 `["conversations"]` 를 무효화하면
 * 펼친 폴더도 함께 다시 받는다(헤더 제목은 정확한 키만 읽으므로 섞이지 않는다).
 */
function folderConversationsKey(userId: string | null | undefined, folderId: string) {
  return [...conversationsQueryKey(userId), "folder", folderId] as const;
}

function FolderItem({
  folder,
  size,
  userId,
  renderRow,
}: {
  folder: ConversationFolder;
  size: SidebarSize;
  userId: string;
  renderRow: (row: SidebarConversation) => ReactNode;
}) {
  const t = useTranslations("sidebar.folders");
  const listId = useId();
  const [open, setOpen] = useState(false);
  const { data: rows, isPending, isError } = useQuery<SidebarConversation[]>({
    queryKey: folderConversationsKey(userId, folder.id),
    queryFn: async () => {
      const res = await ApiClient.get<ApiSuccess<{ sessions?: SidebarConversation[] }>>(
        `/api/chat/conversations?folderId=${encodeURIComponent(folder.id)}&limit=${SIDEBAR_FOLDER_PREVIEW_LIMIT}`,
      );
      return res?.data?.sessions ?? [];
    },
    enabled: open,
    retry: false,
  });
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        className={rowClass(size, { kind: "chat" })}
      >
        {/* 색이 있는 폴더는 시안 `.x-folder-c` 색 점, 없으면 종전 폴더 아이콘(펼치면 열린 폴더) */}
        <FolderMark folder={folder} open={open} iconClassName={rowIconClass(size)} />
        <span className="min-w-0 flex-1 truncate">{folder.name}</span>
        <span className="ml-auto shrink-0 text-xs tabular-nums text-muted">{folder.sessionCount}</span>
      </button>
      {open && (
        <ul id={listId} aria-label={folder.name} className="ml-[18px] space-y-px border-l border-border pl-1.5">
          {isPending && <li className="px-2.5 py-1.5 text-xs text-muted">{t("loading")}</li>}
          {isError && <li className="px-2.5 py-1.5 text-xs text-muted" role="status">{t("loadFailed")}</li>}
          {rows?.length === 0 && <li className="px-2.5 py-1.5 text-xs text-muted">{t("emptyFolder")}</li>}
          {rows?.map((row) => renderRow(row))}
          {rows && folder.sessionCount > rows.length && (
            <li>
              <Link href="/history" className={cn(rowClass(size, { kind: "chat" }), "text-muted")}>
                {t("more", { count: folder.sessionCount - rows.length })}
              </Link>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

/**
 * 사이드바 "폴더" 묶음 — `/api/chat/folders`(157)의 폴더를 개수와 함께 보이고, 누르면 그 폴더의 대화를 편다.
 * 새 폴더는 묶음 머리의 ＋ 로 만든다(이름 + 색 고르기, 227). 이름 · 색 바꾸기와 지우기는 대화 기록(/history) 화면이 맡는다.
 * 색이 있는 폴더는 시안 v2 색 점, 색이 없는 폴더(종전 폴더 · 색 없음을 고른 폴더)는 폴더 아이콘으로 그린다.
 */
export function FolderSection({
  folders,
  size,
  userId,
  query,
  renderRow,
  onCreate,
}: {
  folders: readonly ConversationFolder[];
  size: SidebarSize;
  userId: string;
  /** 사이드바 검색어 — 폴더 이름으로 거른다 */
  query: string;
  renderRow: (row: SidebarConversation) => ReactNode;
  onCreate: (name: string, color: ConversationFolderColor | null) => Promise<void>;
}) {
  const t = useTranslations("sidebar.folders");
  const tFailure = useTranslations("requestFailure");
  const headingId = useId();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState<ConversationFolderColor | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalized = query.trim().toLowerCase();
  const visible = normalized ? folders.filter((f) => f.name.toLowerCase().includes(normalized)) : folders;
  if (normalized && visible.length === 0 && !creating) return null;

  const close = () => {
    setCreating(false);
    setName("");
    setColor(null);
    setError(null);
  };
  const submit = async () => {
    const value = name.trim();
    if (!value || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onCreate(value, color);
      close();
    } catch (e) {
      // 같은 이름(409)·개수 상한 등 — 서버가 준 상태·코드를 함께 보인다
      setError(`${t("createFailed")} ${requestFailureText(describeRequestFailure(e), tFailure)}`);
    } finally {
      setSaving(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void submit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };

  return (
    <section aria-labelledby={headingId} className="mt-3.5">
      <div className="flex items-center">
        <h2 id={headingId} className={cn(groupHeaderClass(size), "flex-1")}>{t("heading")}</h2>
        <button
          type="button"
          onClick={() => (creating ? close() : setCreating(true))}
          aria-label={t("create")}
          aria-expanded={creating}
          className={cn(rowIconButtonClass(size), "mr-1")}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      {creating && (
        <div
          className="px-0.5 pb-1"
          // 이름이 빈 채로 이 칸 밖으로 나가면 닫는다 — 색 칸으로 옮겨 가는 포커스는 안쪽이라 닫지 않는다
          onBlur={(e) => {
            if (!name.trim() && !e.currentTarget.contains(e.relatedTarget as Node | null)) close();
          }}
        >
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={onKey}
            maxLength={CONVERSATION_FOLDER_NAME_MAX_CHARS}
            placeholder={t("namePlaceholder")}
            aria-label={t("namePlaceholder")}
            readOnly={saving}
            aria-busy={saving}
            className={cn(
              "w-full rounded-md border border-border-strong bg-surface px-2.5 text-fg placeholder:text-muted",
              FOCUS_RING,
              size === "drawer" ? "min-h-11 text-[15px]" : "h-8 text-sm pointer-coarse:h-11",
            )}
          />
          {/* 색(227) — 고르지 않으면 색 없음(폴더 아이콘). Enter 는 이름 칸에서 */}
          <FolderColorPicker value={color} onChange={setColor} disabled={saving} className="px-0.5 pt-1" />
          {error && <p role="alert" className="px-1 pt-1 text-xs text-danger">{error}</p>}
        </div>
      )}
      {visible.length === 0 && !creating && <p className="px-2.5 py-1 text-xs text-muted">{t("empty")}</p>}
      <ul className="space-y-px">
        {visible.map((folder) => (
          <FolderItem key={folder.id} folder={folder} size={size} userId={userId} renderRow={renderRow} />
        ))}
      </ul>
    </section>
  );
}
