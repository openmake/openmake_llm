/**
 * 세션 메시지를 store 에 싣는 공용 로더 (F08 PR-6) — 분기(clone) 직후 새 세션으로 전환할 때 사용.
 * 사이드바·히스토리의 기존 로더와 같은 매핑(+ dbId: 분기 기준점 선택용 DB 메시지 id).
 */
import type { ApiSuccess, ChatRole } from "@openmake/shared-types";
import { ApiClient } from "./api-client";
import { appendAnonSessionId } from "./anon-session";
import { mergeSavedAnswer, savedElapsed, savedFeedback, savedSearchCount, withStoppedNotice, type WireMessage } from "./saved-answer";
import { useAppStore } from "./store";

async function fetchSessionMessages(sid: string): Promise<WireMessage[]> {
  const res = await ApiClient.get<ApiSuccess<{ messages?: WireMessage[] }>>(appendAnonSessionId(`/api/chat/sessions/${sid}/messages`));
  return res?.data?.messages ?? [];
}

/**
 * 끊긴 사이 완료돼 이어받을 수 없는 답변을 저장본으로 채운다(resume_none).
 * 채웠으면 true — 저장된 답변이 없거나 그 사이 대화를 바꿨거나 새로 생성 중이면 화면을 건드리지 않고 false.
 */
export async function recoverFinishedAnswer(): Promise<boolean> {
  const sid = useAppStore.getState().currentSessionId;
  if (!sid) return false;
  try {
    const saved = await fetchSessionMessages(sid);
    const st = useAppStore.getState();
    if (st.currentSessionId !== sid || st.isGenerating) return false;
    const next = mergeSavedAnswer(st.chatHistory, saved);
    if (!next) return false;
    st.setChatHistory(() => next);
    return true;
  } catch {
    return false;
  }
}

/** `title` — 부르는 쪽이 아는 그 대화의 제목(분기 응답의 session.title 등). 채팅 헤더가 목록에 없는 대화일 때 쓴다. */
export async function loadSessionIntoStore(sid: string, { title }: { title?: string } = {}): Promise<void> {
  const st = useAppStore.getState();
  st.setArtifacts([]);
  st.setCurrentSessionId(sid);
  st.clearContextRefs();
  // 다른 대화의 대기 메시지가 이 대화로 나가지 않게
  useAppStore.setState({ followupQueue: [], knownSessionTitle: title ? { sessionId: sid, title } : null });
  try {
    const msgs = await fetchSessionMessages(sid);
    st.setChatHistory(() =>
      msgs
        .filter((m) => m.role === "user" || m.role === "assistant" || m.role === "system")
        .flatMap((m) => withStoppedNotice(m, {
          role: m.role as ChatRole,
          content: m.content,
          images: m.images,
          reasoning: m.thinking || undefined,
          reasoningSummary: m.reasoningSummary || undefined,
          ...(m.sources?.length ? { sources: m.sources } : {}),
          // 이 답변을 실제로 생성한 모델(저장된 served model) — 사용자 행의 model 은 요청 모델이라 쓰지 않는다
          ...(m.role === "assistant" && m.model ? { servedModel: m.model } : {}),
          ...savedElapsed(m),
          // 피드백 키 · 내가 남긴 👍/👎(D10)
          ...savedFeedback(m),
          // 검색 횟수(D12)
          ...savedSearchCount(m),
          dbId: m.id !== undefined ? String(m.id) : undefined,
        })),
    );
  } catch {
    /* 조회 실패 — 빈 히스토리 유지 */
  }
}
