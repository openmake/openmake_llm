/**
 * ============================================================
 * 원격 화면 중계의 소켓 — 붙는 것을 받아 방(rooms.ts)에 잇는다
 * ============================================================
 * 채팅 소켓과 같은 포트를 쓰되 경로로 가른다. 중계의 경로가 아니면 채팅 소켓이 받던 그대로 받는다.
 *
 * - PC: `bridge` 스코프의 API 키. 쿠키나 로그인 토큰으로는 붙지 못한다.
 * - 폰: 로그인하지 않는다. 이 길은 계정·세션·DB 를 보지 않는다. `Origin` 은 서버 자신이어야 한다.
 *
 * 꺼져 있으면(기본) 그 경로는 없는 것으로 답하고, 방도 타이머도 만들지 않는다.
 *
 * @module remote-relay/socket
 */
import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { API_KEY_PREFIX } from '../auth/api-key-utils';
import { API_KEY_ACCESS, apiKeyHasScope } from '../config/api-key-scopes';
import { REMOTE_RELAY, RELAY_CLOSE } from '../config/remote-relay';
import { isOriginAllowed } from '../security/cors-policy';
import { auditSecurityEvent } from '../security/security-audit';
import { authenticateWebSocket } from '../sockets/ws-auth';
import { WsConnectionGuard } from '../sockets/ws-connection-guard';
import {
    getEventBus, API_KEY_CHANGED, USER_AUTH_REVOKED, type ApiKeyChangedEvent, type UserAuthRevokedEvent,
} from '../utils/event-bus';
import { createLogger } from '../utils/logger';
import { Rooms, type Desk, type Wire } from './rooms';

const log = createLogger('RemoteRelay');

/** ws 가 maxPayload 를 넘긴 글을 만났을 때 쓰는 번호 */
const WS_MESSAGE_TOO_BIG = 1009;

const REFUSALS = { 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 503: 'Service Unavailable' } as const;

/** 소켓으로 바꾸지 않고 HTTP 로 거절한다 */
function refuse(socket: Duplex, status: keyof typeof REFUSALS): void {
    socket.once('finish', () => socket.destroy());
    socket.end(`HTTP/1.1 ${status} ${REFUSALS[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** 글자 그대로 견준다. 풀어 읽지 않으므로 잘못된 주소에 던지지 않는다 */
function isRelayPath(req: IncomingMessage): boolean {
    return (req.url ?? '').split('?', 1)[0] === REMOTE_RELAY.PATH;
}

/** 허락한 출처이면서 이 요청을 받은 서버 자신인가 */
function isOwnOrigin(req: IncomingMessage): boolean {
    const { origin, host } = req.headers;
    return isOriginAllowed(origin) && !!origin && !!host
        && origin.slice(origin.indexOf('://') + 3).toLowerCase() === host.toLowerCase();
}

function wireOf(ws: WebSocket): Wire {
    const close = ws.close.bind(ws);
    let grace: ReturnType<typeof setTimeout> | null = null;
    ws.once('close', () => { if (grace) clearTimeout(grace); });
    return {
        send: (frame) => ws.send(frame, () => undefined),
        close: (code) => {
            close(code);
            grace ??= setTimeout(() => ws.terminate(), REMOTE_RELAY.CLOSE_GRACE_MS);
        },
        cut: () => ws.terminate(),
        ping: () => ws.ping(undefined, undefined, () => undefined),
        pending: () => ws.bufferedAmount,
    };
}

export class RemoteRelay {
    readonly rooms = new Rooms();
    private readonly wss = new WebSocketServer({
        noServer: true, clientTracking: false, maxPayload: REMOTE_RELAY.MAX_FRAME_BYTES,
    });
    private readonly guard = new WsConnectionGuard();
    private stopped = false;
    /** 키를 확인하는 중인 연결의 수와, 그 사이에 바뀐 키와 계정 */
    private checking = 0;
    private readonly changed = new Set<string>();

    private readonly onKeyChanged = ({ apiKeyId, connections, expiresAtMs }: ApiKeyChangedEvent): void => {
        if (this.checking > 0) this.changed.add(`key:${apiKeyId}`);
        if (connections === 'end') this.rooms.endKey(apiKeyId);
        else this.rooms.setKeyExpiry(apiKeyId, expiresAtMs);
    };
    private readonly onUserRevoked = ({ userId }: UserAuthRevokedEvent): void => {
        if (this.checking > 0) this.changed.add(`user:${userId}`);
        this.rooms.endUser(userId);
    };

    constructor() {
        getEventBus().on(API_KEY_CHANGED, this.onKeyChanged);
        getEventBus().on(USER_AUTH_REVOKED, this.onUserRevoked);
    }

    upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
        if (this.stopped) return refuse(socket, 503);
        if ((req.headers.authorization ?? '').startsWith(`Bearer ${API_KEY_PREFIX}`)) {
            this.upgradeDesk(req, socket, head).catch((e: unknown) => {
                log.warn('PC 를 붙이지 못함:', e);
                socket.destroy();
            });
            return;
        }
        if (!isOwnOrigin(req)) return refuse(socket, 403);
        const admitted = this.rooms.admitPhone(this.guard.getClientIp(req));
        this.open(req, socket, head, null, admitted);
    }

    /** 새로 받지 않고, 붙어 있는 것을 모두 닫는다 */
    stop(): void {
        this.stopped = true;
        getEventBus().off(API_KEY_CHANGED, this.onKeyChanged);
        getEventBus().off(USER_AUTH_REVOKED, this.onUserRevoked);
        this.rooms.endAll();
    }

    private async upgradeDesk(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
        this.checking++;
        try {
            const auth = await authenticateWebSocket(req, log);
            if (socket.destroyed) return;
            if (this.stopped) return refuse(socket, 503);
            const { userId, apiKeyId, apiKeyScopes, tokenExpiresAtMs } = auth;
            if (!userId || !apiKeyId) return refuse(socket, 401);
            const scope = API_KEY_ACCESS.remoteRelay;
            if (!apiKeyHasScope(apiKeyScopes, scope)) {
                void auditSecurityEvent({
                    action: 'security.authz_denied',
                    userId,
                    resourceType: 'websocket',
                    resourceId: 'ws remote_relay',
                    details: { reason: 'api_key_scope', scope, apiKeyId },
                    ipAddress: this.guard.getClientIp(req),
                }).catch(() => undefined);
                return refuse(socket, 403);
            }
            // 확인하는 사이에 키나 계정이 바뀌었으면 방금 읽은 것을 믿지 않는다
            if (this.changed.has(`key:${apiKeyId}`) || this.changed.has(`user:${userId}`)) return refuse(socket, 401);
            this.open(req, socket, head, { userId, apiKeyId, expiresAtMs: tokenExpiresAtMs ?? null }, true);
        } finally {
            if (--this.checking === 0) this.changed.clear();
        }
    }

    private open(req: IncomingMessage, socket: Duplex, head: Buffer, desk: Desk | null, admitted: boolean): void {
        this.wss.handleUpgrade(req, socket, head, (ws) => {
            ws.on('error', () => undefined); // ws 가 스스로 닫는다
            const wire = wireOf(ws);
            if (!admitted) return wire.close(RELAY_CLOSE.TOO_MANY);
            const link = this.rooms.add(wire, desk);
            // ws 가 스스로 닫는 때(너무 큰 글, 웹소켓의 틀을 어긴 글, 상대가 닫자고 한 때) 소켓이 다 닫히기를
            // 기다리지 않고 자리를 비운다. 너무 큰 글의 번호는 중계의 것으로 바꾼다.
            const close = ws.close.bind(ws);
            ws.close = (code, reason) => {
                close(code === WS_MESSAGE_TOO_BIG ? RELAY_CLOSE.FRAME_TOO_BIG : code, reason);
                this.rooms.closing(link);
            };
            ws.on('message', (data, isBinary) => this.rooms.receive(link, data as Buffer, isBinary));
            ws.on('pong', () => { link.alive = true; });
            ws.on('close', () => this.rooms.left(link));
        });
    }
}

/**
 * 채팅 소켓이 받는 upgrade 가운데 중계의 경로만 가로챈다. 다른 경로는 받은 그대로 채팅 소켓에 넘긴다.
 * @returns 서버가 내려갈 때 부를 것. 꺼져 있으면 null
 */
export function attachRemoteRelay(chat: WebSocketServer, enabled: boolean = REMOTE_RELAY.ENABLED): RemoteRelay | null {
    const relay = enabled ? new RemoteRelay() : null;
    const toChat = chat.handleUpgrade.bind(chat);
    chat.handleUpgrade = (req, socket, head, done) => {
        if (!isRelayPath(req)) return toChat(req, socket, head, done);
        socket.on('error', () => socket.destroy());
        if (relay) relay.upgrade(req, socket, head);
        else refuse(socket, 404);
    };
    return relay;
}
