/**
 * API 키로 인증한 소켓의 스코프 검사(보안 점검 A1-5) — REST 의 requireScope 와 같은 표(config/api-key-scopes)를 본다.
 * 쿠키·JWT·게스트 연결은 스코프 개념이 없어 그대로 통과한다.
 *
 * @module sockets/ws-api-key-gate
 */
import type { WebSocket } from 'ws';
import type { ExtendedWebSocket } from './ws-types';
import { apiKeyHasScope, FULL_ACCESS_SCOPE, WS_MESSAGE_ACCESS, type ApiKeyScope } from '../config/api-key-scopes';
import { auditSecurityEvent } from '../security/security-audit';
import { connectionErrorFrame } from './ws-connection-locales';

/** 이 연결이 그 스코프의 데이터를 받아도 되는가 */
export function connectionHasScope(ws: WebSocket, scope: ApiKeyScope): boolean {
    const scopes = (ws as ExtendedWebSocket)._apiKeyScopes;
    return scopes === undefined || apiKeyHasScope(scopes, scope);
}

/** 이 연결이 보낸 메시지를 처리해도 되는가 — 아니면 오류를 알리고 감사에 남긴 뒤 false. 연결은 닫지 않는다. */
export function allowApiKeyMessage(ws: WebSocket, type: string): boolean {
    const scope = WS_MESSAGE_ACCESS[type];
    if (connectionHasScope(ws, scope ?? FULL_ACCESS_SCOPE)) return true;
    if (!scope) return false; // 모르는 종류 — 종전처럼 조용히 버린다(새 앱이 옛 서버에 보내는 메시지)
    const ext = ws as ExtendedWebSocket;
    ws.send(connectionErrorFrame(ext._noticeLanguage, 'apiKeyScopeDenied'));
    void auditSecurityEvent({
        action: 'security.authz_denied',
        userId: ext._authenticatedUserId,
        resourceType: 'websocket',
        resourceId: `ws ${type}`,
        details: { reason: 'api_key_scope', scope, apiKeyId: ext._apiKeyId },
        ipAddress: ext._clientIp,
    }).catch(() => undefined);
    return false;
}
