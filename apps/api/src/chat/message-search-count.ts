/**
 * 턴별 웹 검색 횟수(시안 D12) — 스트리밍 중 search_count 로 내보낸 값을 messageId(클라이언트에 발급한 id)로 모았다가
 * assistant 행 저장 시 꺼내 `conversation_messages.search_count`(228)에 넣는다. 저장 값이 생성 중 알약과 같아
 * 다시 열어도 숫자가 바뀌지 않는다. 세는 규칙은 @openmake/config search-count 한 곳, 세는 자리는 sockets/ws-chat-sources.
 * 수명 · 개수 상한은 같은 길로 저장되는 출처(chat/message-sources)와 같다.
 *
 * @module chat/message-search-count
 */
import { MESSAGE_SOURCES_LIMITS } from '../config/runtime-limits';

const pending = new Map<string, { count: number; at: number }>();

function sweep(now: number): void {
    for (const [k, v] of pending) {
        if (now - v.at > MESSAGE_SOURCES_LIMITS.TTL_MS) pending.delete(k);
    }
    while (pending.size > MESSAGE_SOURCES_LIMITS.MAX_PENDING) {
        const oldest = pending.keys().next().value;
        if (oldest === undefined) break;
        pending.delete(oldest);
    }
}

/** 이 턴의 검색을 하나 더하고 지금까지의 횟수를 돌려준다 */
export function addMessageSearch(messageId: string, now = Date.now()): number {
    if (!messageId) return 0;
    const prev = pending.get(messageId);
    const count = (prev && now - prev.at <= MESSAGE_SOURCES_LIMITS.TTL_MS ? prev.count : 0) + 1;
    pending.delete(messageId);
    pending.set(messageId, { count, at: now });
    sweep(now);
    return count;
}

/** 저장 시 1회 꺼낸다(꺼내면 지운다). 검색이 없었거나 오래됐으면 undefined */
export function takeMessageSearchCount(messageId: string | undefined, now = Date.now()): number | undefined {
    if (!messageId) return undefined;
    const v = pending.get(messageId);
    pending.delete(messageId);
    return v && now - v.at <= MESSAGE_SOURCES_LIMITS.TTL_MS ? v.count : undefined;
}

export function clearMessageSearchCounts(): void {
    pending.clear();
}
