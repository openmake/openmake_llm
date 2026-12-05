/**
 * 사이드바 "최근 대화" 질의 키 — 누구의 목록인지 담는다. /api/chat/conversations 는 토큰이 없으면
 * 200 + 게스트 빈 목록을 주므로, 키에 사용자가 없으면 refresh 전에 받은 게스트 결과가 굳는다.
 * 무효화는 앞부분 ["conversations"] 로 하면 사용자 키 질의까지 닿는다.
 */
export function conversationsQueryKey(userId: string | null | undefined): readonly [string, string] {
  return ["conversations", userId ?? "guest"];
}

/** "최근 대화" 목록의 한 줄 — GET /api/chat/conversations 의 sessions[] (이 키의 캐시에 담기는 모양). */
export interface ConversationRow {
  id?: string;
  sessionId?: string;
  title?: string;
  name?: string;
  updatedAt?: string;
  createdAt?: string;
}

/** 목록에서 그 대화의 제목. 대화가 목록에 없거나 제목이 비었으면 undefined — 부르는 쪽이 대신할 문구를 고른다. */
export function conversationTitleFrom(
  rows: readonly ConversationRow[] | undefined,
  sessionId: string | null | undefined,
): string | undefined {
  if (!sessionId || !rows) return undefined;
  const row = rows.find((r) => (r.id ?? r.sessionId) === sessionId);
  return row?.title?.trim() || row?.name?.trim() || undefined;
}

/** 대화를 연 쪽이 넘긴 제목(store.knownSessionTitle) — 지금 세션의 것일 때만. 다른 세션이거나 비었으면 undefined. */
export function knownTitleFor(
  known: { sessionId: string; title: string } | null | undefined,
  sessionId: string | null | undefined,
): string | undefined {
  if (!sessionId || known?.sessionId !== sessionId) return undefined;
  return known.title.trim() || undefined;
}
