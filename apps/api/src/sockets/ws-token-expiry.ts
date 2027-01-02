/**
 * 접속 토큰이 만료된 연결 — 답을 만드는 중이면 닫기를 미루고, 그동안은 새 일을 받지 않는다.
 * 답이 끝나면 다음 메시지나 다음 심박에서 만료로 닫는다. 계정이 막히거나 자격이 폐기된 연결은 여기를 거치지 않고 바로 끊는다(ws-user-eviction).
 *
 * @module sockets/ws-token-expiry
 */
import type { WebSocket } from 'ws';
import { createLogger } from '../utils/logger';
import { connectionErrorFrame } from './ws-connection-locales';
import type { ExtendedWebSocket, WSMessage } from './ws-types';

const log = createLogger('WebSocketHandler');
const deferred = new WeakSet<ExtendedWebSocket>();

/** 만료됐지만 답을 만드는 중이라 닫기를 미루는 연결인가 — 미룰 때 한 번 적는다 */
export function defersExpiry(extWs: ExtendedWebSocket): boolean {
    if (!extWs._abortController) return false;
    if (!deferred.has(extWs)) {
        deferred.add(extWs);
        log.info('[WS] 인증 토큰 만료 — 답을 만드는 중이라 끝날 때까지 연결을 닫지 않는다');
    }
    return true;
}

/** 만료된 동안에도 받는 것 — 만들던 답을 멈추는 것과 토큰을 새로 내는 것(새 토큰이 없으면 handler 가 거절한다) */
const ACCEPTED: ReadonlySet<string> = new Set<WSMessage['type']>(['abort', 'refresh']);

/**
 * 닫기를 미룬 연결에 온 메시지를 거절한다. @returns 거절했는가
 * 새 질문과 이어받기에는 만료를 알린다. 그 밖의 요청은 적기만 한다 — 화면은 오류 안내를 만들던 답의 실패로 읽는다.
 */
export function refuseWhileExpired(ws: WebSocket, type: unknown): boolean {
    if (typeof type === 'string' && ACCEPTED.has(type)) return false;
    log.info('[WS] 인증 토큰이 만료된 연결의 요청을 거절했다');
    if (type === 'chat' || type === 'resume') refuseExpired(ws);
    return true;
}

/** 만료를 알린다 — 연결은 닫지 않는다 */
export function refuseExpired(ws: WebSocket): void {
    ws.send(connectionErrorFrame((ws as ExtendedWebSocket)._noticeLanguage, 'tokenExpired'));
}
