"use client";

/**
 * 대화 행 메뉴의 동작과 항목 — 사이드바 행 · 채팅 머리줄 제목(▾) · 대화 기록 행(⋯)이 같은 것을 쓴다(시안 v2 행 메뉴).
 * 동작(이름 바꾸기 · 폴더로 옮기기 · 삭제)은 종전 사이드바의 것을 그대로 옮겼다 — 같은 API · 같은 토스트 · 같은 확인 창.
 * 고정(227)도 같은 PATCH 로 여기서 한다 — 세 화면이 같은 캐시를 먼저 바꿔 고정 묶음이 바로 움직인다.
 * 메뉴 항목은 화면마다 가진 동작만 싣는다(예: 기록 행은 폴더 · 태그 정리 창, 머리줄은 공유 단추가 따로 있어 공유를 싣지 않는다).
 */
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Check, FolderInput, FolderMinus, Pencil, Pin, PinOff, Share2, Tags, Trash2 } from "lucide-react";
import type { DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import type { ApiSuccess, ConversationFolder } from "@openmake/shared-types";
import { FolderColorDot } from "@/components/folder-color";
import { folderColorOf } from "@/lib/constants/folder-colors";
import { ApiClient } from "@/lib/api-client";
import { appendAnonSessionId } from "@/lib/anon-session";
import { confirmDialog } from "@/lib/confirm-dialog";
import { conversationsQueryKey } from "@/lib/conversations-query";
import { describeRequestFailure, requestFailureText, type RequestFailure } from "@/lib/request-failure";
import { useAppStore } from "@/lib/store";
import { notify } from "@/lib/toast";
import { foldersQueryKey } from "./folder-section";

/** 사이드바 "최근 대화" 한 줄의 모양 중 동작에 필요한 것 */
type ListedConversation = { id?: string; sessionId?: string; title?: string | null; folderId?: string | null; pinnedAt?: string | null };

/** 고정 상한을 넘었을 때 서버가 주는 오류 코드(409) — 안내 문구를 따로 고른다 */
const PIN_LIMIT_CODE = "PIN_LIMIT";

/** 대화 폴더 목록 — 사이드바 · 머리줄 · 명령 팔레트가 같은 캐시를 읽는다 */
export async function fetchConversationFolders(): Promise<ConversationFolder[]> {
  const res = await ApiClient.get<ApiSuccess<{ folders?: ConversationFolder[] }>>("/api/chat/folders", {
    redirectOnUnauthorized: false,
  });
  return res?.data?.folders ?? [];
}

/** 로그인 사용자의 대화 폴더 — 서버가 게스트 폴더를 받지 않으므로 게스트는 null(폴더로 옮기기를 뺀다) */
export function useConversationFolders(): ConversationFolder[] | null {
  const user = useAppStore((s) => s.auth.currentUser);
  const { data: folders = null } = useQuery<ConversationFolder[] | null>({
    queryKey: foldersQueryKey(user?.id),
    queryFn: fetchConversationFolders,
    enabled: !!user,
    retry: false,
  });
  return user ? folders : null;
}

export interface MoveUndo {
  previousFolderId: string | null;
  folderName?: string;
}

/** 대화 동작 — 이름 바꾸기 · 폴더로 옮기기(되돌리기 토스트) · 삭제(확인 창). 실패는 토스트 · 콘솔에 원인과 함께 */
export function useConversationActions() {
  const t = useTranslations("sidebar");
  const tFailure = useTranslations("requestFailure");
  const tToast = useTranslations("toast");
  const queryClient = useQueryClient();
  const clearChat = useAppStore((s) => s.clearChat);
  const userId = useAppStore((s) => s.auth.currentUser?.id);

  const reportFailure = (what: string, sid: string, message: string, failure: RequestFailure) => {
    console.error(`[sidebar] ${what}`, { sessionId: sid, ...failure });
    notify({ tone: "error", message, detail: requestFailureText(failure, tFailure) });
  };

  // 삭제 — DELETE /api/chat/sessions/:sid (소유자/익명 소유 검증). true 면 지워졌다
  const deleteSession = async (sid: string, title: string): Promise<boolean> => {
    if (!(await confirmDialog({ message: t("deleteConfirm", { title }), confirmLabel: t("deleteChat"), tone: "danger" }))) return false;
    let failure: RequestFailure | null = null;
    try {
      await ApiClient.del(appendAnonSessionId(`/api/chat/sessions/${sid}`));
    } catch (err) {
      failure = describeRequestFailure(err);
    }
    if (!failure && sid === useAppStore.getState().currentSessionId) clearChat();
    // 실패해도 목록은 다시 받는다 — 응답 전에 끊긴 요청은 서버에서 이미 지워졌을 수 있고, 그때 목록에 남아 있으면 '안 지워졌다'로 읽힌다.
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    if (failure) {
      reportFailure("대화 삭제 실패", sid, t("deleteFailed"), failure);
      return false;
    }
    // 폴더의 대화 수가 줄었을 수 있다
    void queryClient.invalidateQueries({ queryKey: ["chat-folders"] });
    notify({ tone: "success", message: tToast("chatDeleted") });
    return true;
  };

  // 이름 바꾸기 — PATCH /api/chat/sessions/:sid {title} (익명 세션도 자기 것이면 허용). 목록 · 채팅 머리줄에 바로 보이게 먼저 바꿔 둔다.
  const renameSession = async (sid: string, title: string) => {
    queryClient.setQueryData<ListedConversation[]>(conversationsQueryKey(userId), (rows) =>
      rows?.map((r) => ((r.id ?? r.sessionId) === sid ? { ...r, title } : r)),
    );
    const known = useAppStore.getState().knownSessionTitle;
    if (known?.sessionId === sid) useAppStore.setState({ knownSessionTitle: { sessionId: sid, title } });
    let failure: RequestFailure | null = null;
    try {
      await ApiClient.patch(appendAnonSessionId(`/api/chat/sessions/${sid}`), { title });
    } catch (err) {
      failure = describeRequestFailure(err);
    }
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    if (failure) reportFailure("대화 이름 바꾸기 실패", sid, t("rowMenu.renameFailed"), failure);
  };

  // 폴더로 옮기기 · 폴더에서 빼기 — 대화 기록 화면과 같은 PATCH {folderId} (로그인한 본인 대화만).
  // 옮기면 시안 v2 처럼 토스트에 "되돌리기"를 단다 — 누르면 원래 폴더(없었으면 폴더 밖)로 다시 PATCH 한다.
  const moveSession = async (sid: string, folderId: string | null, undoable?: MoveUndo): Promise<void> => {
    let failure: RequestFailure | null = null;
    try {
      await ApiClient.patch(appendAnonSessionId(`/api/chat/sessions/${sid}`), { folderId });
    } catch (err) {
      failure = describeRequestFailure(err);
    }
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    void queryClient.invalidateQueries({ queryKey: ["chat-folders"] });
    if (failure) {
      reportFailure("대화 폴더 옮기기 실패", sid, t("rowMenu.moveFailed"), failure);
      return;
    }
    // 되돌린 이동은 다시 알리지 않는다(목록이 곧바로 원래대로 보인다)
    if (!undoable) return;
    notify({
      id: `move:${sid}`,
      tone: "success",
      message: folderId ? t("rowMenu.moved", { folder: undoable.folderName ?? "" }) : t("rowMenu.unfiled"),
      action: { label: tToast("undo"), onAction: () => void moveSession(sid, undoable.previousFolderId) },
    });
  };

  // 고정 · 고정 풀기(227) — PATCH {pinned} (로그인한 본인 대화만). 목록에 바로 보이게 먼저 바꿔 두고, 끝나면 서버 값으로 다시 받는다.
  // 상한(409 PIN_LIMIT)은 원인 문구 대신 "몇 개를 풀고 다시" 안내를 보인다.
  const pinSession = async (sid: string, pinned: boolean): Promise<boolean> => {
    const key = conversationsQueryKey(userId);
    const before = queryClient.getQueryData<ListedConversation[]>(key);
    queryClient.setQueryData<ListedConversation[]>(key, (rows) =>
      rows?.map((r) =>
        (r.id ?? r.sessionId) === sid ? { ...r, pinnedAt: pinned ? (r.pinnedAt ?? new Date().toISOString()) : null } : r,
      ),
    );
    let failure: RequestFailure | null = null;
    try {
      await ApiClient.patch(appendAnonSessionId(`/api/chat/sessions/${sid}`), { pinned });
    } catch (err) {
      failure = describeRequestFailure(err);
    }
    if (failure && before) queryClient.setQueryData(key, before);
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    if (!failure) return true;
    if (failure.kind === "http" && failure.code === PIN_LIMIT_CODE) {
      notify({ tone: "error", message: t("rowMenu.pinLimit") });
      return false;
    }
    reportFailure(pinned ? "대화 고정 실패" : "대화 고정 풀기 실패", sid, t(pinned ? "rowMenu.pinFailed" : "rowMenu.unpinFailed"), failure);
    return false;
  };

  return { deleteSession, renameSession, moveSession, pinSession };
}

/**
 * 제목 자리에서 바로 이름 바꾸기 — 사이드바 행과 채팅 머리줄 제목이 같은 규칙을 쓴다.
 * Enter 저장 · Esc 취소(둘 다 제목 단추로 포커스를 돌린다) · 다른 곳을 누르면 저장, 한글 조합 중 Enter 는 글자 확정.
 */
export function useInlineRename<T extends HTMLElement>(
  title: string,
  onRename: (next: string) => void | Promise<void>,
  /** 편집을 끝낸 뒤 포커스를 돌려줄 곳 — 없으면 titleRef(제목 단추에 ref 를 달 수 없는 곳은 이것으로 찾는다) */
  focusTarget?: () => HTMLElement | null | undefined,
) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const titleRef = useRef<T>(null);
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
      (focusTarget?.() ?? titleRef.current)?.focus();
    }
    // focusTarget 은 렌더마다 새 함수일 수 있다 — 편집 상태가 바뀔 때만 본다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const start = () => {
    finished.current = false;
    setDraft(title);
    setEditing(true);
  };
  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    setEditing(false);
    const next = draft.trim();
    if (save && next && next !== title) void onRename(next);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // 한글 조합 중 Enter 는 글자 확정이다 — 저장하지 않는다
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      refocusTitle.current = true;
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      refocusTitle.current = true;
      finish(false);
    }
  };
  return {
    editing,
    start,
    titleRef,
    inputProps: {
      ref: inputRef,
      value: draft,
      onChange: (e: ChangeEvent<HTMLInputElement>) => setDraft(e.target.value),
      onKeyDown,
      onBlur: () => finish(true),
    },
  };
}

export interface ConversationMenuHandlers {
  /** 지금 대화가 든 폴더 — 폴더 항목에 ✓ 를 달고 "폴더에서 빼기"를 보인다 */
  folderId?: string | null;
  /** 로그인 사용자의 폴더. null(게스트)이거나 onMove 가 없으면 "폴더로 옮기기"를 뺀다 */
  folders?: readonly ConversationFolder[] | null;
  onRename?: () => void;
  onMove?: (folderId: string | null) => void;
  /** 폴더 · 태그 정리 창(대화 기록) — 폴더 하위 메뉴 대신 쓴다 */
  onOrganize?: () => void;
  /** 지금 고정돼 있는지 — 항목 이름이 "고정" / "고정 풀기" 로 바뀐다 */
  pinned?: boolean;
  /** 고정 · 풀기(227). 서버가 로그인한 본인 대화에만 허락하므로 게스트는 넘기지 않는다(항목이 빠진다) */
  onTogglePin?: () => void;
  onShare?: () => void;
  onDelete: () => void;
}

type Translate = ReturnType<typeof useTranslations>;

/**
 * 행 메뉴 항목 — 순서는 시안 v2 행 메뉴: 이름 바꾸기 · 폴더로 옮기기 · 고정 · 공유 · (선) · 삭제.
 * t 는 "sidebar" 묶음, tShare 는 "conversationShare", tOrganize 는 "history.folders" 묶음.
 */
export function conversationMenuItems(
  { t, tShare, tOrganize }: { t: Translate; tShare?: Translate; tOrganize?: Translate },
  { folderId = null, folders = null, onRename, onMove, onOrganize, pinned = false, onTogglePin, onShare, onDelete }: ConversationMenuHandlers,
): DropdownMenuOption[] {
  const folderItems: DropdownMenuOption[] =
    folders && onMove
      ? [
          ...(folders.length === 0
            ? [{ id: "none", label: t("rowMenu.noFolders"), isDisabled: true }]
            : folders.map((f) => {
                const here = f.id === folderId;
                const color = folderColorOf(f);
                return {
                  id: f.id,
                  label: f.name,
                  // 색이 있는 폴더는 이름 앞에 색 점(꾸밈 — 이름이 뜻을 전한다)
                  ...(color ? { icon: <FolderColorDot color={color} className="mx-1" /> } : {}),
                  isDisabled: here,
                  endContent: here ? <Check className="h-4 w-4" aria-label={t("rowMenu.currentFolder")} /> : undefined,
                  onClick: () => onMove(f.id),
                };
              })),
          ...(folderId
            ? [
                { type: "divider" as const },
                { id: "unfile", label: t("rowMenu.removeFromFolder"), icon: <FolderMinus className="h-4 w-4" />, onClick: () => onMove(null) },
              ]
            : []),
        ]
      : [];
  return [
    ...(onRename ? [{ id: "rename", label: t("rowMenu.rename"), icon: <Pencil className="h-4 w-4" />, onClick: onRename }] : []),
    ...(folderItems.length ? [{ id: "move", label: t("rowMenu.moveToFolder"), icon: <FolderInput className="h-4 w-4" />, items: folderItems }] : []),
    ...(onOrganize && tOrganize ? [{ id: "organize", label: tOrganize("organizeTitle"), icon: <Tags className="h-4 w-4" />, onClick: onOrganize }] : []),
    ...(onTogglePin
      ? [
          pinned
            ? { id: "unpin", label: t("rowMenu.unpin"), icon: <PinOff className="h-4 w-4" />, onClick: onTogglePin }
            : { id: "pin", label: t("rowMenu.pin"), icon: <Pin className="h-4 w-4" />, onClick: onTogglePin },
        ]
      : []),
    ...(onShare && tShare ? [{ id: "share", label: tShare("button"), icon: <Share2 className="h-4 w-4" />, onClick: onShare }] : []),
    { type: "divider" as const },
    // 행 메뉴 안이라 "삭제" 만으로 대상이 분명하다(메뉴 이름 "{title} 대화 메뉴", 시안 v2 행 메뉴). 확인 창 단추는 무엇을 지우는지 드러나게 "대화 삭제"(deleteChat)
    { id: "delete", label: t("rowMenu.delete"), icon: <Trash2 className="h-4 w-4" />, variant: "destructive" as const, onClick: onDelete },
  ];
}
