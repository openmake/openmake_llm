import type { ApiSuccess } from "@openmake/shared-types";
import { appendAnonSessionId } from "./anon-session";
import { ApiClient } from "./api-client";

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

/**
 * 서버가 목록에 함께 주는 폴더(157) · 고정 시각(227)과, 본문 검색(`q`)일 때 맞은 자리 앞뒤 글(snippet).
 * pinnedAt — 있으면 고정한 대화(값은 고정한 시각, 고정 묶음 안의 순서). 종전 서버는 싣지 않는다(고정 없음으로 본다).
 */
export type ConversationListRow = ConversationRow & { folderId?: string | null; pinnedAt?: string | null; snippet?: string };

/** 고정한 대화 — 고정 시각이 늦은 것부터(시안 v2 "고정됨" 묶음) */
export function pinnedConversations<T extends { pinnedAt?: string | null }>(rows: readonly T[]): T[] {
  return rows.filter((r) => !!r.pinnedAt).sort((a, b) => (b.pinnedAt ?? "").localeCompare(a.pinnedAt ?? ""));
}

/**
 * "최근 대화" 목록을 받는다 — 사이드바와 명령 팔레트가 같은 키(conversationsQueryKey)로 함께 쓴다.
 * excludeHidden=true — 프로젝트(Knowledge)에 연결된 대화는 최근 대화 목록에서 빼고 프로젝트 섹션에만 둔다.
 * 서버 측 필터라 페이지가 짧아지지 않는다. /history 는 이 플래그 없이 호출해 전부 보여준다.
 */
export async function fetchRecentConversations(): Promise<ConversationListRow[]> {
  const res = await ApiClient.get<ApiSuccess<{ sessions?: ConversationListRow[] }>>(
    appendAnonSessionId("/api/chat/conversations?excludeHidden=true"),
  );
  return res?.data?.sessions ?? [];
}

/** 대화 본문 검색 질의 키 — "최근 대화" 키 아래에 둬서 대화를 지우거나 옮겨 `["conversations"]` 를 무효화하면 함께 다시 받는다 */
export function conversationSearchQueryKey(userId: string | null | undefined, query: string) {
  return [...conversationsQueryKey(userId), "search", query] as const;
}

/** 대화 본문 검색 — 대화 기록 화면과 같은 `GET /api/chat/conversations?q=`(제목·본문, 맞은 자리 snippet) */
export async function searchConversations(query: string, limit: number): Promise<ConversationListRow[]> {
  const res = await ApiClient.get<ApiSuccess<{ sessions?: ConversationListRow[] }>>(
    appendAnonSessionId(`/api/chat/conversations?limit=${limit}&q=${encodeURIComponent(query)}`),
  );
  return res?.data?.sessions ?? [];
}

/** 최근 대화를 묶는 날짜 칸 — 사이드바 묶음 이름과 팔레트 오른쪽 표시가 같은 기준을 쓴다 */
export type ConversationDateGroup = "today" | "yesterday" | "previous7Days" | "older";
export const CONVERSATION_DATE_GROUP_ORDER: ConversationDateGroup[] = ["today", "yesterday", "previous7Days", "older"];

export function conversationDateGroup(updatedAt?: string, now: Date = new Date()): ConversationDateGroup {
  if (!updatedAt) return "older";
  const ts = new Date(updatedAt).getTime();
  if (!Number.isFinite(ts)) return "older";
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayMs = 86_400_000;
  if (ts >= startOfToday) return "today";
  if (ts >= startOfToday - dayMs) return "yesterday";
  if (ts >= startOfToday - 7 * dayMs) return "previous7Days";
  return "older";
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
