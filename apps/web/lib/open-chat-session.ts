import type { ApiSuccess, SearchSourceRef } from "@openmake/shared-types";
import { appendAnonSessionId } from "./anon-session";
import { ApiClient } from "./api-client";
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
}

let latestLoad = 0;

/** Load a saved conversation. Callers navigate only if the selection is still current. */
export async function openChatSession(sessionId: string): Promise<boolean> {
  const load = ++latestLoad;
  const { chatEpoch, setArtifacts, setCurrentSessionId, clearContextRefs, setChatHistory } = useAppStore.getState();
  setArtifacts([]);
  setCurrentSessionId(sessionId);
  clearContextRefs();

  let messages: LoadedMessage[] | undefined;
  try {
    const response = await ApiClient.get<ApiSuccess<{ messages?: LoadedMessage[] }>>(
      appendAnonSessionId(`/api/chat/sessions/${sessionId}/messages`),
    );
    messages = response?.data?.messages ?? [];
  } catch {
    // Keep the current behavior on a failed lookup.
  }

  const current = useAppStore.getState();
  if (load !== latestLoad || chatEpoch !== current.chatEpoch || sessionId !== current.currentSessionId) return false;
  if (messages) {
    const history = messages
      .filter((message) => message.role === "user" || message.role === "assistant" || message.role === "system")
      .map((message) => ({
        role: message.role as ChatRole,
        content: message.content,
        images: message.images,
        reasoning: message.thinking || undefined,
        reasoningSummary: message.reasoningSummary || undefined,
        ...(message.sources?.length ? { sources: message.sources } : {}),
        ...(message.role === "assistant" && message.model ? { servedModel: message.model } : {}),
        dbId: message.id !== undefined ? String(message.id) : undefined,
      }));
    setChatHistory(() => history);
  }
  return true;
}
