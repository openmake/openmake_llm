/**
 * 기록 화면 머리 총계(시안 v2 H3 "대화 312 · 에이전트 작업 28 · 폴더 3") — `GET /api/chat/sessions/summary` 응답 해석(순수).
 * 목록 API 는 상한(대화 100 · 작업 20)이 있어 배열 길이를 총계로 쓰지 않는다. 폴더 수는 화면이 받은 폴더 목록(상한 없음) 길이를 쓴다.
 */
export interface HistoryTotals {
  conversations: number;
  agentTasks: number;
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/** 서버 응답 data → 총계. 숫자가 하나라도 이상하면 null — 머리는 설명 문장으로 둔다(가짜 숫자 금지) */
export function parseHistoryTotals(data: unknown): HistoryTotals | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const conversations = count(d.conversations);
  const agentTasks = count(d.agentTasks);
  return conversations === null || agentTasks === null ? null : { conversations, agentTasks };
}
