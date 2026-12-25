"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchModels, type ModelEntry, type ModelsPayload } from "./models-api";
import { useAppStore } from "./store";
import { useViewerKnown } from "./use-viewer-known";

/** 모델 목록을 다시 받기 전까지 쓰는 시간(ms) */
const MODELS_STALE_MS = 60_000;

/** 쓰임마다 — 서버가 모델에 단 표시와, 표시가 없는 옛 서버에 그 목록만 따로 묻는 방법 */
const USES = {
  chat: { fits: (m: ModelEntry) => m.chatCapable, ask: { chatOnly: true } },
  assignable: { fits: (m: ModelEntry) => m.roleAssignable, ask: { usableOnly: true } },
} as const;

/**
 * 모델 목록은 한 번만 받아 쓰임에 따라 가른다 — 입력창(채팅)과 모델 배정(대화형 자리·전체)이 저마다 받으면, 외부 키를 등록한
 * 사용자는 수백 개짜리 목록을 세 번 받는다. 옛 서버의 모델에는 표시가 없다 — 그때만 그 쓰임의 목록을 따로 받는다.
 * 외부 provider 모델은 인증 사용자에게만 실리므로 사용자 단위로 캐시한다 — 로그아웃/로그인 전환 시 게스트 목록(로컬 1개)이
 * 재사용돼 저장 선택을 지우던 결함이 있었다. 키는 `["models"]` 로 시작한다 — 외부 키를 바꾸면 함께 다시 받는다.
 * 이 목록에는 description·capabilities·pricing 이 없다(`fields=basic`) — 비전·도구 능력이 필요한 화면은 쓰지 않는다.
 */
function useModelsFor(use: keyof typeof USES, enabled: boolean) {
  const { fits, ask } = USES[use];
  const user = useAppStore((s) => s.auth.currentUser?.id ?? "guest");
  const ready = useViewerKnown() && enabled;
  const whole = useQuery({
    queryKey: ["models", "list", user],
    queryFn: () => fetchModels({ basic: true }),
    staleTime: MODELS_STALE_MS,
    enabled: ready,
  });
  const unmarked = whole.data?.models.some((m) => fits(m) === undefined) ?? false;
  const asked = useQuery({
    queryKey: ["models", use, user],
    queryFn: () => fetchModels(ask),
    staleTime: MODELS_STALE_MS,
    enabled: ready && unmarked,
  });
  const marked = useMemo<ModelsPayload | undefined>(
    () => whole.data && { ...whole.data, models: whole.data.models.filter(fits) },
    [whole.data, fits],
  );
  return { data: unmarked ? asked.data : marked, all: whole.data?.models, error: whole.error ?? (unmarked ? asked.error : null) };
}

/**
 * 채팅 모델 목록(로컬 + 등록된 외부 LLM) — 입력창의 모델 칩, 오류 안내의 "다른 모델로"(L14), 답변의 모델 이름, 비교, 설정의 기본 모델이
 * 같은 캐시를 쓴다. 보이지 않는 동안에는 `enabled` 를 끈다.
 */
export function useChatModels(enabled = true) {
  return useModelsFor("chat", enabled);
}

/** 대화형 자리에 배정할 수 있는 모델(`data`)과 전체(`all` — 이미지·임베딩 같은 기능 자리용) */
export function useAssignableModels() {
  return useModelsFor("assignable", true);
}
