import type { ApiSuccess, SearchSourceRef } from "@openmake/shared-types";
import { appendAnonSessionId } from "./anon-session";
import { ApiClient } from "./api-client";
import { savedElapsed, savedFeedback, savedSearchCount, withStoppedNotice } from "./saved-answer";
import { useAppStore, type ChatRole } from "./store";

interface LoadedMessage {
  id?: string | number;
  role: string;
  content: string;
  images?: string[];
  thinking?: string;
  reasoningSummary?: string;
  sources?: SearchSourceRef[];
  model?: string;
  responseTimeMs?: number;
  clientMessageId?: string;
  feedback?: "thumbs_up" | "thumbs_down";
  searchCount?: number;
  /** 끝까지 받지 못하고 중단된 답 */
  interrupted?: boolean;
}

let latestLoad = 0;

/**
 * - `opened`: the conversation is now shown; callers may navigate to the chat.
 * - `superseded`: a newer selection or New Chat took over while loading; do nothing.
 * - `failed`: the lookup failed and the previous conversation was put back; tell the user.
 */
export type OpenChatSessionResult = "opened" | "superseded" | "failed";

/**
 * Load a saved conversation. Callers navigate only on `opened`.
 * `title` is the title the caller showed for it (list row); the chat header falls back to it
 * when the conversation is not in the sidebar's recent list.
 */
export async function openChatSession(
  sessionId: string,
  { title }: { title?: string } = {},
): Promise<OpenChatSessionResult> {
  const load = ++latestLoad;
  const before = useAppStore.getState();
  const { chatEpoch, setArtifacts, setCurrentSessionId, clearContextRefs, setChatHistory } = before;
  const previous = {
    currentSessionId: before.currentSessionId,
    knownSessionTitle: before.knownSessionTitle,
    artifacts: before.artifacts,
    activeArtifactId: before.activeArtifactId,
    contextRefs: before.contextRefs,
  };
  setArtifacts([]);
  setCurrentSessionId(sessionId);
  useAppStore.setState({ knownSessionTitle: title ? { sessionId, title } : null });
  clearContextRefs();

  let messages: LoadedMessage[] | undefined;
  try {
    const response = await ApiClient.get<ApiSuccess<{ messages?: LoadedMessage[] }>>(
      appendAnonSessionId(`/api/chat/sessions/${sessionId}/messages`),
    );
    messages = response?.data?.messages ?? [];
  } catch {
    // Handled below as a failed lookup.
  }

  const current = useAppStore.getState();
  if (load !== latestLoad || chatEpoch !== current.chatEpoch || sessionId !== current.currentSessionId) return "superseded";
  if (!messages) {
    // The screen still shows the previous conversation. Keeping the new session id would send that
    // conversation's history under this session on the next message, so switch back to it.
    useAppStore.setState(previous);
    return "failed";
  }
  const history = messages
    .filter((message) => message.role === "user" || message.role === "assistant" || message.role === "system")
    .flatMap((message) => withStoppedNotice(message, {
      role: message.role as ChatRole,
      content: message.content,
      images: message.images,
      reasoning: message.thinking || undefined,
      reasoningSummary: message.reasoningSummary || undefined,
      ...(message.sources?.length ? { sources: message.sources } : {}),
      ...(message.role === "assistant" && message.model ? { servedModel: message.model } : {}),
      ...savedElapsed(message),
      // 피드백 키 · 내가 남긴 👍/👎(D10) — 다시 연 답에도 피드백 단추가 있고 고른 쪽이 켜진다
      ...savedFeedback(message),
      // 검색 횟수(D12) — 요약 알약 "검색 N회" 가 생성 중과 같은 숫자다
      ...savedSearchCount(message),
      dbId: message.id !== undefined ? String(message.id) : undefined,
    }));
  setChatHistory(() => history);
  return "opened";
}
