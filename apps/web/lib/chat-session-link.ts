"use client";

/**
 * 대화 링크 — `/?c=<대화 id>`. 명령 팔레트에서 ⌘↵(Ctrl+↵)로 대화를 새 창에 열 때 쓴다(시안 v2 ⌘K "⌘↵ 새 창", K2).
 * 채팅 화면이 열리며 한 번 읽어 그 대화를 열고, 주소에서 지운다(새로 고쳐도 다시 열지 않는다).
 * 대화를 읽는 길은 사이드바와 같다(openChatSession → GET /api/chat/sessions/:id/messages, 소유 확인은 서버).
 */
import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { openChatSession } from "./open-chat-session";
import { notify } from "./toast";

export const CHAT_SESSION_PARAM = "c";

export function chatSessionHref(sessionId: string): string {
  return `/?${CHAT_SESSION_PARAM}=${encodeURIComponent(sessionId)}`;
}

/** 지금 주소의 대화 링크 id — 없으면 null */
export function sessionIdFromLocation(search: string): string | null {
  const id = new URLSearchParams(search).get(CHAT_SESSION_PARAM)?.trim();
  return id ? id : null;
}

/** 채팅 화면에 놓는 자리 — 그리는 것은 없다 */
export function OpenSessionFromLink(): null {
  const tChat = useTranslations("chat");
  useEffect(() => {
    const id = sessionIdFromLocation(window.location.search);
    if (!id) return;
    // 주소에서 먼저 지운다 — 새로 고침 · 뒤로 가기에서 다시 열지 않게(다른 쿼리는 남긴다)
    const url = new URL(window.location.href);
    url.searchParams.delete(CHAT_SESSION_PARAM);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    void openChatSession(id).then((result) => {
      if (result === "failed") notify({ tone: "error", message: tChat("openSessionFailed") });
    });
    // 열릴 때 한 번만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
