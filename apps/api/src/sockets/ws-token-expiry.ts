/**
 * 접속 토큰의 만료 — 가까우면 알리고, 지나면 닫으며 만들던 답을 이어받기 유예로 넘긴다.
 *
 * @module sockets/ws-token-expiry
 */
import type { WebSocket } from 'ws';
import { WS_LIMITS } from '../config/timeouts';
import { createLogger } from '../utils/logger';
import { closeExpiredBridge } from './ws-bridge-handler';
import { connectionErrorFrame } from './ws-connection-locales';
import { getInFlightStreamRegistry } from './ws-stream-registry';
import type { ExtendedWebSocket } from './ws-types';

const log = createLogger('WebSocketHandler');

/**
 * 접속 토큰이 만료된 연결을 닫는다 — 메시지를 받을 때와 심박이 같은 길을 쓴다.
 * 만들던 답은 이어받기 유예로 넘긴다. 그때는 안내를 보내지 않는다: 화면에서 그 답의 실패로 읽힌다. 화면은 사유를 보고 토큰을 갱신한 뒤 다시 붙어 이어받는다.
 */
export function closeExpired(ws: WebSocket, notify: boolean, unregister: () => void): void {
    const extWs = ws as ExtendedWebSocket;
    const resumable = releaseStream(extWs);
    log.info(`[WS] 인증 토큰 만료 → 연결 종료 (이어받을 답 ${resumable ? '있음' : '없음'})`);
    if (notify && !resumable) ws.send(connectionErrorFrame(extWs._noticeLanguage, 'tokenExpired'));
    unregister();
    // 키가 만료된 브리지 연결은 따로 정한 사유로 닫는다(앱이 만료를 알린다)
    if (!closeExpiredBridge(ws)) ws.close(1008, 'token_expired');
}

/** 만들던 답을 이어받기 유예로 넘긴다 — 이어받을 수 없는 답이면 바로 멈춘다. @returns 이어받을 수 있는가 */
export function releaseStream(extWs: ExtendedWebSocket): boolean {
    if (getInFlightStreamRegistry().detach(extWs)) return true;
    extWs._abortController?.abort();
    extWs._abortController = null;
    return false;
}

/** 만료가 가까우면 알린다 — 메시지가 없는 연결도 심박마다 본다 */
export function warnExpiry(ws: WebSocket): void {
    const extWs = ws as ExtendedWebSocket;
    if (extWs._authTokenExpiresAtMs) {
        const now = Date.now();
        const remainingMs = extWs._authTokenExpiresAtMs - now;
        if (remainingMs > 0 && remainingMs <= WS_LIMITS.AUTH_EXPIRY_WARNING_WINDOW_MS) {
            const warnedAt = extWs._lastExpiryWarningAtMs || 0;
            if (now - warnedAt > WS_LIMITS.AUTH_EXPIRY_WARNING_COOLDOWN_MS) {
                ws.send(JSON.stringify({ type: 'token_warning', message: '인증 토큰이 곧 만료됩니다. refresh 메시지로 토큰을 갱신하세요.' }));
                extWs._lastExpiryWarningAtMs = now;
            }
        }
    }
}
