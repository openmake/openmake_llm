"use client";

/**
 * Knowledge 화면(사이드바 밖: 목록·상세)에서 대화를 여는 동작 — 사이드바의 openSession 과 같은 절차를
 * 재현한다(아티팩트 비움 → 세션 지정 → contextRefs 리셋 → 메시지 로드 → 채팅으로 전환).
 * 새 대화는 서버가 만든 sessionId 를 현재 세션으로 세팅해, 다음 WS 채팅 메시지가 그 세션으로 실려 가게 한다
 * (use-chat-socket 은 전송 시 store.currentSessionId 를 읽는다).
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { useAppStore } from "@/lib/store";
import { openChatSession } from "@/lib/open-chat-session";
import { notify } from "@/lib/toast";
import { knowledgeApi } from "./api";

export function useSessionActions() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const tChat = useTranslations("chat");

  /** title — 그 대화의 제목(채팅 헤더가 보인다. 프로젝트 대화는 "최근 대화" 목록에 없어 여기서 넘겨야 한다) */
  const openSession = async (sessionId: string, title?: string) => {
    const result = await openChatSession(sessionId, { title });
    if (result === "failed") notify({ tone: "error", message: tChat("openSessionFailed") });
    else if (result === "opened") router.push("/");
  };

  /** 새 대화: 서버가 세션을 만들고 Space 에 연결한다 → 빈 채팅으로 그 세션을 연다. */
  const startConversation = async (spaceId: string) => {
    const sessionId = await knowledgeApi.newConversation(spaceId);
    const s = useAppStore.getState();
    s.clearChat(); // history·contextRefs·아티팩트·currentSessionId 초기화
    s.setCurrentSessionId(sessionId); // clearChat 이 null 로 비운 뒤 새 세션 지정(순서 중요)
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    void queryClient.invalidateQueries({ queryKey: ["knowledge", "space", spaceId] });
    router.push("/");
  };

  return { openSession, startConversation };
}
