/**
 * WS 채팅 요청 보조 — 웹검색 출처 발행(F19.4, 턴 단위 누적) · 검색 횟수(D12)와 요청 필드 파싱. ws-chat-handler(600줄 가드)에서 분리.
 *
 * @module sockets/ws-chat-sources
 */
import { isSearchToolName } from '@openmake/config';
import { recordMessageSources } from '../chat/message-sources';
import { addMessageSearch } from '../chat/message-search-count';
import { createLogger } from '../utils/logger';
import type { SearchSourceRef } from '../tools/web-search/types';
import type { WSMessage } from './ws-types';

const log = createLogger('SearchSources');

/** 출처가 있으면 이 턴(messageId)에 기록하고 search_sources 로 보낸다 — 본문 [N] 칩·재로드 미리보기용. */
export function emitSearchSources(out: (payload: Record<string, unknown>) => void, messageId: string, sources: SearchSourceRef[] | undefined): void {
    if (!sources?.length) return;
    const normalized = recordMessageSources(messageId, sources);
    if (!normalized.length) return;
    out({ type: 'search_sources', messageId, sources: normalized });
    log.info(`[SearchSources] n=${normalized.length} messageId=${messageId}`);
}

/**
 * 턴 단위 출처 발행기 — 만들 때 턴 시작 출처(사전 주입·통합)를 보내고, 돌려준 함수는 도구 출처를 받을 때마다
 * 지금까지의 것에 이어 붙여 다시 보낸다. 도구 출처 번호가 호출마다 이어지므로(11~, 41~ — web_search 는 호출당 최대 30건) 마지막 검색 것으로 덮으면
 * 앞 검색을 인용한 본문 [N] 칩이 빈다. 클라이언트·저장(recordMessageSources)은 마지막으로 받은 목록을 쓴다.
 */
export function createTurnSourceEmitter(out: (payload: Record<string, unknown>) => void, messageId: string, turnStartSources: SearchSourceRef[]): (toolSources: SearchSourceRef[] | undefined) => void {
    const turnSources = [...turnStartSources];
    emitSearchSources(out, messageId, turnSources);
    return (toolSources) => {
        if (!toolSources?.length) return;
        turnSources.push(...toolSources);
        emitSearchSources(out, messageId, turnSources);
    };
}

/**
 * 턴 단위 검색 횟수(D12) — 사전 검색을 돌렸으면 만들 때 1회로 보내고, 돌려준 함수는 모델이 부른 도구가 검색 도구일 때마다
 * 하나 더해 다시 보낸다(search_count). 같은 값을 저장 길(chat/message-search-count)에 남겨 다시 연 답도 같은 숫자다.
 * 세는 규칙은 @openmake/config search-count.
 */
export function createTurnSearchCounter(out: (payload: Record<string, unknown>) => void, messageId: string, preSearched: boolean): (toolName: string) => void {
    const add = () => out({ type: 'search_count', messageId, count: addMessageSearch(messageId) });
    if (preSearched) add();
    return (toolName) => {
        if (isSearchToolName(toolName)) add();
    };
}

/** 기기 GPS 위치(옵트인) — 범위 밖/비정상 값은 무시(fail-safe) */
export function parseUserLocation(msg: WSMessage): { lat: number; lng: number } | undefined {
    const loc = (msg as { userLocation?: { lat?: unknown; lng?: unknown } }).userLocation;
    if (!loc || typeof loc.lat !== 'number' || typeof loc.lng !== 'number') return undefined;
    if (loc.lat < -90 || loc.lat > 90 || loc.lng < -180 || loc.lng > 180) return undefined;
    return { lat: loc.lat, lng: loc.lng };
}
