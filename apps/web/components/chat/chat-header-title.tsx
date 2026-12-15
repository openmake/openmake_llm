"use client";

import { useCallback, useId, useRef, useState, useSyncExternalStore } from "react";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { ChevronDown, PanelRight } from "lucide-react";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useNarrowShell } from "@/lib/mobile-shell";
import { ConversationShareModal } from "@/components/chat/conversation-share-modal";
import {
  conversationsQueryKey,
  conversationTitleFrom,
  knownTitleFor,
  type ConversationListRow,
  type ConversationRow,
} from "@/lib/conversations-query";
import {
  conversationMenuItems,
  useConversationActions,
  useConversationFolders,
  useInlineRename,
} from "@/components/sidebar/conversation-actions";

/**
 * 서버가 새 대화의 제목으로 쓰는 첫 질문 글자 수 — apps/api config/service-limits SESSION_TITLE_FROM_MESSAGE_CHARS 와 같다.
 * 임시 제목을 같은 길이로 잘라, 목록이 다시 받아져 서버 제목으로 바뀌어도 글자가 달라지지 않게 한다.
 */
export const PROVISIONAL_TITLE_CHARS = 30;

/** 첫 질문 앞부분 — 제목을 아직 모를 때(첫 답을 받는 중 등) 머리줄 임시 제목. 글이 없으면(그림만 보냄) null */
export function provisionalTitle(history: readonly { role: string; content?: string }[]): string | null {
  const first = history.find((m) => m.role === "user");
  const text = first?.content?.trim();
  return text ? text.slice(0, PROVISIONAL_TITLE_CHARS) : null;
}

/** 머리줄 제목 단추 — 시안 .x-title: 높이 32 · 좌우 8 · 14/500 · 사이 6 · ▾ 14(secondary) · 모서리 element(터치 44). 좁은 화면은 15(시안 모바일 .x-title) */
const TITLE_BUTTON =
  "inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-[var(--radius-element)] px-2 text-sm font-medium text-fg transition-colors hover:bg-[var(--color-overlay-hover)] aria-expanded:bg-[var(--color-overlay-hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent pointer-coarse:h-11 max-lg:text-[15px]";

/**
 * 채팅 헤더 제목 — 보고 있는 대화의 제목. 새 대화(세션 없음)이거나 제목을 모르면 "새 대화".
 * 예전엔 늘 "새 대화"라, 로고로 돌아와 이어지는 대화도 새 대화처럼 보였다(2026-12-05).
 *
 * 제목은 사이드바가 받아 둔 "최근 대화" 목록 캐시에서 읽기만 한다. useQuery 를 쓰지 않는다 — 관찰자를 붙이면
 * 그 옵션이 사이드바 질의의 옵션(queryFn·retry)을 덮어쓰고, queryFn 이 없다는 개발 경고도 렌더마다 난다.
 * 그래서 이 표시 때문에 목록을 부르는 일이 없다. 첫 답변이 끝나면 use-chat-socket 이 목록을 무효화하고,
 * 사이드바가 다시 받은 결과(첫 메시지로 붙은 제목)가 여기에도 반영된다.
 * 목록에 없는 대화(프로젝트에 연결된 대화, 최근 목록 밖의 오래된 대화, 방금 분기한 대화)는 대화를 연 쪽이 넘긴
 * 제목(store.knownSessionTitle)을 쓴다. 목록 쪽이 먼저다 — 답변마다 다시 받아 더 새롭다.
 * 둘 다 모르면(첫 답을 받는 중) 첫 질문 앞부분을 임시 제목으로 둔다(시안 v2 — 생성 중에도 머리줄에 제목).
 *
 * 저장된 대화(세션 있음)는 제목이 단추가 되고 ▾ 메뉴(이름 바꾸기 · 폴더로 옮기기 · 고정 · 삭제)를 연다 — 사이드바 행 메뉴와 같은 동작.
 * 공유는 머리줄 오른쪽 "공유" 단추가 따로 맡는다. 좁은 화면(lg 아래)은 머리줄 오른쪽에 ✎ 만 있어 공유 · 아티팩트 패널 열기도 이 메뉴에 든다.
 *
 * 빈 화면(새 대화 · 메시지 없음 · 제목 모름)에서는 "새 대화"를 화면에서 감춘다(시안: 빈 화면 머리줄에 제목 없음).
 * 화면낭독기용 쪽 제목(h1)으로는 남긴다 — sr-only.
 */
export function ChatHeaderTitle() {
  const t = useTranslations("sidebar");
  const client = useQueryClient();
  const sessionId = useAppStore((s) => s.currentSessionId);
  const userId = useAppStore((s) => s.auth.currentUser?.id);
  const known = useAppStore((s) => s.knownSessionTitle);
  const empty = useAppStore((s) => s.chatHistory.length === 0);
  const provisional = useAppStore((s) => provisionalTitle(s.chatHistory));
  const queryKey = conversationsQueryKey(userId);
  const queryHash = hashKey(queryKey);
  const subscribe = useCallback(
    (onChange: () => void) =>
      client.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === queryHash) onChange();
      }),
    [client, queryHash],
  );
  const readRows = () => client.getQueryData<ConversationRow[]>(queryKey);
  const rows = useSyncExternalStore(subscribe, readRows, readRows);
  const title = conversationTitleFrom(rows, sessionId) ?? knownTitleFor(known, sessionId) ?? provisional ?? undefined;
  if (sessionId) {
    const row = rows?.find((r) => (r.id ?? r.sessionId) === sessionId) as ConversationListRow | undefined;
    return (
      <TitleMenu
        key={sessionId}
        sessionId={sessionId}
        title={title ?? t("newChat")}
        folderId={row?.folderId ?? null}
        pinned={!!row?.pinnedAt}
        canPin={!!userId}
      />
    );
  }
  return (
    <h1 className={cn("truncate px-2 text-sm font-medium text-fg max-lg:text-[15px]", empty && !title && "sr-only")} title={title}>
      {title ?? t("newChat")}
    </h1>
  );
}

/** 저장된 대화의 제목 단추 + ▾ 메뉴. 이름 바꾸기는 제목 자리의 입력칸에서 한다(사이드바 행과 같은 규칙) */
function TitleMenu({
  sessionId,
  title,
  folderId,
  pinned,
  canPin,
}: {
  sessionId: string;
  title: string;
  folderId: string | null;
  /** 목록 캐시가 아는 고정 상태 — 목록 밖의 대화(프로젝트에 연결된 대화 등)는 고정 안 됨으로 보인다 */
  pinned: boolean;
  /** 로그인 사용자만 고정할 수 있다(서버가 본인 대화만 받는다) */
  canPin: boolean;
}) {
  const t = useTranslations("sidebar");
  const tShare = useTranslations("conversationShare");
  const tArtifacts = useTranslations("artifacts");
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const folders = useConversationFolders();
  const { renameSession, moveSession, deleteSession, pinSession } = useConversationActions();
  // 좁은 화면은 머리줄 오른쪽에 ✎ 만 두므로 공유 · 아티팩트 패널 열기를 이 메뉴가 맡는다(app/(workspace)/page.tsx)
  const narrow = useNarrowShell();
  const artifactCount = useAppStore((s) => s.artifacts.length);
  const openArtifacts = useAppStore((s) => s.setArtifactPanelOpen);
  const [sharing, setSharing] = useState(false);
  // 제목 단추의 ref 는 메뉴가 쓴다 — 편집을 끝내면 제목 안에서 단추를 찾아 포커스를 돌려준다
  const rename = useInlineRename<HTMLButtonElement>(
    title,
    (next) => renameSession(sessionId, next),
    () => headingRef.current?.querySelector<HTMLElement>("[data-chat-title]"),
  );
  const items = conversationMenuItems(
    { t, tShare },
    {
      folderId,
      folders,
      onRename: rename.start,
      onMove: (id) =>
        void moveSession(sessionId, id, { previousFolderId: folderId, folderName: folders?.find((f) => f.id === id)?.name }),
      pinned,
      onTogglePin: canPin ? () => void pinSession(sessionId, !pinned) : undefined,
      onShare: narrow ? () => setSharing(true) : undefined,
      onDelete: () => void deleteSession(sessionId, title),
    },
  );
  if (narrow && artifactCount > 0) {
    // 삭제 앞의 구분선 바로 앞 — 공유 다음 자리
    const divider = items.findIndex((item) => "type" in item && item.type === "divider");
    items.splice(divider < 0 ? items.length : divider, 0, {
      id: "artifacts",
      label: tArtifacts("artifactCount", { count: artifactCount }),
      icon: <PanelRight className="h-4 w-4" />,
      onClick: () => openArtifacts(true),
    });
  }
  return (
    <>
      {/* 메뉴(닫혀 있어도 DOM 에 있다)가 제목 안에 놓이므로 쪽 제목의 이름은 제목 글자에만 묶는다 */}
      <h1 ref={headingRef} className="min-w-0 text-sm font-medium text-fg max-lg:text-[15px]" aria-labelledby={rename.editing ? undefined : titleId}>
        {rename.editing ? (
          <input
            {...rename.inputProps}
            aria-label={t("rowMenu.renameLabel")}
            className="h-8 w-[min(28rem,60vw)] min-w-0 rounded-[var(--radius-element)] border border-accent bg-surface px-2 text-sm font-medium text-fg outline-none pointer-coarse:h-11"
          />
        ) : (
          <DropdownMenu
            items={items}
            menuWidth={208}
            alignment="start"
            renderTrigger={(props) => (
              <button
                type="button"
                {...props}
                data-chat-title=""
                // 이름은 보이는 제목 그대로 — 쪽 제목(h1)의 이름이 "… 대화 메뉴"가 되지 않게. 메뉴임은 aria-haspopup 이 알린다
                title={title}
                className={TITLE_BUTTON}
              >
                <span id={titleId} className="min-w-0 truncate">{title}</span>
                <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-2" />
              </button>
            )}
          />
        )}
      </h1>
      {sharing && <ConversationShareModal sessionId={sessionId} onCloseAction={() => setSharing(false)} />}
    </>
  );
}
