/**
 * 저장된 답변으로 화면의 마지막 답변을 채우는 판정(순수) — 연결이 끊긴 사이 답변이 완료돼
 * 서버에 이어받을 스트림이 없을 때(resume_none) 쓴다.
 */
import type { SearchSourceRef } from "@openmake/shared-types";

export interface WireMessage {
  id?: string | number;
  role: string;
  content: string;
  images?: string[];
  thinking?: string;
  reasoningSummary?: string;
  sources?: SearchSourceRef[];
  model?: string;
  responseTimeMs?: number;
  /** 답의 스트림 messageId — 피드백 키(키 없이 저장된 답에는 없다) */
  clientMessageId?: string;
  /** 내가 이 답에 남긴 마지막 👍/👎(D10) */
  feedback?: "thumbs_up" | "thumbs_down";
  /** 이 답의 웹 검색 횟수(D12) — 검색이 없었거나 옛 답에는 없다 */
  searchCount?: number;
  /** 끝까지 받지 못하고 중단된 답 — content 는 그때까지 받은 글(없으면 빈 글) */
  interrupted?: boolean;
}

/** 답 자리에 그리는 "멈춤" 안내 — 생성 중 멈췄을 때 붙는 것(ws aborted)과 같은 모양. 글은 메시지 목록이 화면 언어로 넣는다 */
const STOPPED_NOTICE = { role: "system", notice: true, noticeKind: "stopped", content: "" } as const;

/**
 * 저장된 메시지 하나 → 화면 메시지들. 중단된 답은 받은 데까지의 답 뒤에 "멈춤" 안내를 붙이고, 보일 것이 없으면(본문·생각 없음) 안내만 남긴다.
 */
export function withStoppedNotice<T extends { role: string; content: string; reasoning?: string }>(
  saved: Pick<WireMessage, "role" | "interrupted">,
  shown: T,
): Array<T | typeof STOPPED_NOTICE> {
  if (saved.role !== "assistant" || saved.interrupted !== true) return [shown];
  return shown.content.trim() || shown.reasoning ? [shown, STOPPED_NOTICE] : [STOPPED_NOTICE];
}

/** 저장된 답의 검색 횟수(D12) — 양의 정수일 때만 싣는다. 없으면 알약이 종전대로 센다(가짜 값 금지) */
export function savedSearchCount(m: Pick<WireMessage, "role" | "searchCount">): { searchCount?: number } {
  const n = m.searchCount;
  return m.role === "assistant" && typeof n === "number" && Number.isInteger(n) && n > 0 ? { searchCount: n } : {};
}

/**
 * 저장된 답의 피드백 자리(D10) — 화면 메시지의 id(라이브 답의 done messageId 와 같은 값)와 내가 남긴 👍/👎.
 * 키가 없는 답(REST · 분기로 복사한 답 등)은 싣지 않는다 — 피드백 단추도 없다(종전과 같다).
 */
export function savedFeedback(m: Pick<WireMessage, "role" | "clientMessageId" | "feedback">): { id?: string; feedback?: "thumbs_up" | "thumbs_down" } {
  if (m.role !== "assistant" || !m.clientMessageId) return {};
  return { id: m.clientMessageId, ...(m.feedback === "thumbs_up" || m.feedback === "thumbs_down" ? { feedback: m.feedback } : {}) };
}

/**
 * 저장된 답변 소요 시간 → 화면 메시지의 elapsedMs(동작 줄 "모델 · 9.2초"·요약 알약의 초).
 * 서버가 잰 답변 생성 시간이다 — 이번 브라우저에서 잰 턴 시간과 같은 자리에 쓴다. 값이 없거나 이상하면 싣지 않는다(가짜 값 금지).
 */
export function savedElapsed(m: Pick<WireMessage, "role" | "responseTimeMs">): { elapsedMs?: number } {
  const ms = m.responseTimeMs;
  return m.role === "assistant" && typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? { elapsedMs: ms } : {};
}

interface LocalMessage {
  role: string;
  content: string;
  notice?: boolean;
  streaming?: boolean;
  dbId?: string;
  reasoning?: string;
  reasoningSummary?: string;
  sources?: SearchSourceRef[];
  servedModel?: string;
  agentTask?: unknown;
  elapsedMs?: number;
  id?: string;
  feedback?: "thumbs_up" | "thumbs_down";
  searchCount?: number;
}

/**
 * 저장본의 마지막이 **같은 질문에 대한 답변**일 때만 화면의 마지막 답변을 그 내용으로 바꾼 새 목록을 준다.
 * 아니면 null — 답변이 저장되지 않았는데 이전 답변으로 덮지 않는다.
 */
export function mergeSavedAnswer<T extends LocalMessage>(local: readonly T[], saved: readonly WireMessage[]): T[] | null {
  const answer = saved[saved.length - 1];
  if (!answer || answer.role !== "assistant" || !answer.content) return null;
  const dbId = answer.id !== undefined ? String(answer.id) : undefined;
  if (dbId !== undefined && local.some((m) => m.dbId === dbId)) return null; // 이미 화면에 있는 지난 답변
  const isTurn = (m: { role: string; notice?: boolean }) => !m.notice && (m.role === "user" || m.role === "assistant");
  const localTurns = local.filter(isTurn);
  const lastUser = [...localTurns].reverse().find((m) => m.role === "user");
  const savedUser = [...saved].reverse().find((m) => m.role === "user");
  if (!lastUser || !savedUser || lastUser.content !== savedUser.content) return null;

  const patch: Partial<LocalMessage> = {
    content: answer.content,
    streaming: false,
    ...(answer.thinking ? { reasoning: answer.thinking } : {}),
    ...(answer.reasoningSummary ? { reasoningSummary: answer.reasoningSummary } : {}),
    ...(answer.sources?.length ? { sources: answer.sources } : {}),
    ...(answer.model ? { servedModel: answer.model } : {}),
    ...savedElapsed(answer),
    ...savedFeedback(answer),
    ...savedSearchCount(answer),
    ...(dbId !== undefined ? { dbId } : {}),
  };
  const stopped = answer.interrupted === true ? [STOPPED_NOTICE as unknown as T] : [];
  const next = [...local];
  const target = localTurns[localTurns.length - 1];
  if (target.role === "assistant") {
    if (target.agentTask || target.dbId) return null;
    const i = local.lastIndexOf(target);
    next.splice(i, 1, { ...target, ...patch }, ...stopped);
  } else {
    next.splice(local.lastIndexOf(target) + 1, 0, { role: "assistant", ...patch } as T, ...stopped);
  }
  return next;
}
