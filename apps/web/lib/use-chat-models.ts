"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchModels } from "./models-api";
import { useAppStore } from "./store";

/** 채팅 모델 목록을 다시 받기 전까지 쓰는 시간(ms) */
const CHAT_MODELS_STALE_MS = 60_000;

/**
 * 채팅 모델 목록(로컬 + 등록된 외부 LLM) — 입력창의 모델 칩과 오류 안내의 "다른 모델로"(L14)가 같은 캐시를 쓴다.
 * 외부 provider 모델은 인증 사용자에게만 실리므로 사용자 단위로 캐시한다 — 로그아웃/로그인 전환 시 게스트 목록(로컬 1개)이
 * 재사용돼 저장 선택을 지우던 결함이 있었다.
 */
export function useChatModels() {
  const currentUserId = useAppStore((s) => s.auth.currentUser?.id ?? null);
  return useQuery({
    queryKey: ["models", "chat", currentUserId ?? "guest"],
    queryFn: () => fetchModels({ chatOnly: true }),
    staleTime: CHAT_MODELS_STALE_MS,
  });
}
