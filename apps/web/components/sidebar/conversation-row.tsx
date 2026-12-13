"use client";

import { useTranslations } from "next-intl";
import { Ellipsis, Pin } from "lucide-react";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import type { ConversationFolder } from "@openmake/shared-types";
import type { ConversationRow as ListRow } from "@/lib/conversations-query";
import { cn } from "@/lib/utils";
import { FOCUS_RING, rowClass, rowIconButtonClass, type SidebarSize } from "./styles";
import { conversationMenuItems, useInlineRename } from "./conversation-actions";

/** "최근 대화" 목록 한 줄 + 서버가 함께 주는 폴더(157) · 고정 시각(227) */
export type SidebarConversation = ListRow & { folderId?: string | null; pinnedAt?: string | null };

export function conversationId(row: SidebarConversation): string | undefined {
  return row.id ?? row.sessionId;
}

/**
 * 대화 한 줄 — 제목 단추 + ⋯ 메뉴(이름 바꾸기 · 폴더로 옮기기 · 고정 · 공유 · 삭제 — 항목은 conversation-actions 공용).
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
  onTogglePin,
  showPin = false,
  onShare,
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
  /** 고정 · 풀기(227) — 게스트는 넘기지 않는다(항목이 빠진다) */
  onTogglePin?: () => void;
  /** 제목 앞에 핀을 그린다 — "고정됨" 묶음의 줄 */
  showPin?: boolean;
  /** 공유 창을 연다(머리줄 "공유"와 같은 창) — 없으면 항목을 뺀다 */
  onShare?: () => void;
  onDelete: () => void;
}) {
  const t = useTranslations("sidebar");
  const tShare = useTranslations("conversationShare");
  const rename = useInlineRename<HTMLButtonElement>(title, onRename);
  const { editing, titleRef } = rename;
  const pinned = !!row.pinnedAt;

  const items = conversationMenuItems(
    { t, tShare },
    {
      folderId: row.folderId ?? null,
      folders,
      onRename: rename.start,
      onMove: (id) => void onMove(id),
      pinned,
      onTogglePin,
      onShare,
      onDelete,
    },
  );

  return (
    <li className="group relative flex items-center">
      {editing ? (
        <input
          {...rename.inputProps}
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
          {/* 고정됨 묶음의 줄 — 시안 v2 처럼 14px 핀(묶음 이름 "고정됨"이 뜻을 전해 꾸밈으로 둔다) */}
          {showPin && <Pin className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />}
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
