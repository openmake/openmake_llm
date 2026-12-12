"use client";

import { useCallback, useSyncExternalStore } from "react";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { conversationsQueryKey, conversationTitleFrom, knownTitleFor, type ConversationRow } from "@/lib/conversations-query";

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
  const title = conversationTitleFrom(rows, sessionId) ?? knownTitleFor(known, sessionId);
  return (
    <h1 className={cn("truncate text-sm font-semibold text-fg", empty && !title && "sr-only")} title={title}>
      {title ?? t("newChat")}
    </h1>
  );
}
