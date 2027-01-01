/**
 * ============================================================
 * 원격 화면 중계의 소켓 — 붙는 것을 받아 방(rooms.ts)에 잇는다
 * ============================================================
 * 채팅 소켓과 같은 포트를 쓰되 경로로 가른다. 중계의 경로가 아니면 채팅 소켓이 받던 그대로 받는다.
 *
 * - PC: `Authorization` 에 실은 `bridge` 스코프의 API 키. 쿠키와 로그인 토큰은 읽지 않는다.
 * - 폰: 로그인하지 않는다. 이 길은 계정·세션·DB 를 보지 않는다. `Origin` 은 서버 자신이어야 한다.
 *
 * 꺼져 있으면(기본) 아무것도 가로채지 않고, 방도 타이머도 만들지 않는다.
 *
 * @module remote-relay/socket
 */
import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { API_KEY_PREFIX } from '../auth/api-key-utils';
import { getConfig } from '../config';
import { API_KEY_ACCESS } from '../config/api-key-scopes';
import { REMOTE_RELAY, RELAY_CLOSE } from '../config/remote-relay';
import { getUnifiedDatabase } from '../data/models/unified-database';
import { isOriginAllowed } from '../security/cors-policy';
import { resolveAuthFromApiKey } from '../sockets/ws-auth';
import { WsConnectionGuard } from '../sockets/ws-connection-guard';
import { addressBlock, clientIpFrom } from '../utils/client-ip';
import {
    getEventBus, API_KEY_CHANGED, USER_AUTH_REVOKED, type ApiKeyChangedEvent, type UserAuthRevokedEvent,
} from '../utils/event-bus';
import { createLogger } from '../utils/logger';
import { Rooms, type Desk, type Link, type Wire } from './rooms';

const log = createLogger('RemoteRelay');

/** ws 가 maxPayload 를 넘긴 글을 만났을 때 쓰는 번호 */
const WS_MESSAGE_TOO_BIG = 1009;

const REFUSALS = { 401: 'Unauthorized', 403: 'Forbidden', 429: 'Too Many Requests', 503: 'Service Unavailable' } as const;

const BEARER = 'Bearer ';

/** 소켓으로 바꾸지 않고 HTTP 로 거절한다 */
function refuse(socket: Duplex, status: keyof typeof REFUSALS): void {
    socket.once('finish', () => socket.destroy());
    socket.end(`HTTP/1.1 ${status} ${REFUSALS[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** 글자 그대로 견준다. 풀어 읽지 않으므로 잘못된 주소에 던지지 않는다 */
function isRelayPath(req: IncomingMessage): boolean {
    return (req.url ?? '').split('?', 1)[0] === REMOTE_RELAY.PATH;
}

/**
 * 허락한 출처이면서 이 요청을 받은 서버 자신인가. 스킴은 https 여야 한다 — 폰의 브라우저는 그 밖에서 열쇠를 만들지 못한다.
 * 앞단이 TLS 를 풀면 이 소켓은 늘 평문이므로 소켓으로는 가르지 않는다. http 는 이 컴퓨터 안의 주소에 평문으로 붙은 때뿐이다.
 */
function isOwnOrigin(req: IncomingMessage): boolean {
    const { origin, host } = req.headers;
    if (!origin || !host || !isOriginAllowed(origin)) return false;
    const plain = LOOPBACK.test(host) && !('encrypted' in req.socket);
    return origin.toLowerCase() === `${plain ? 'http' : 'https'}://${host}`.toLowerCase();
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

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

/** 확인을 기다리는 쪽이 떠났다는 표. 읽고 있어야 떠난 것을 안다. 답을 받기 전에 먼저 보내는 것도 떠난 것으로 본다 */
const LEFT = ['data', 'end', 'close'] as const;

/** 로그에는 오류의 종류만 남긴다. 오류의 글과 딸린 값에는 이 경로에서 남기지 않기로 한 것이 섞일 수 있다 */
const kindOf = (e: unknown): string => (e instanceof Error ? e.name : typeof e);
const AUTH_LOG = {
    info: (text: string) => log.info(text),
    warn: (text: string, e?: unknown) => log.warn(e === undefined ? text : `${text} ${kindOf(e)}`),
};

/**
 * 키의 스코프가 모자란 것을 감사 기록에 남긴다. 행은 다른 경로(auditSecurityEvent)와 같고, 저장은 여기서 바로 한다 —
 * 저장하지 못한 때에도 이 경로의 로그에는 오류의 종류만 남아야 한다.
 */
async function recordDenied(userId: string, apiKeyId: string, scope: string, ipAddress: string): Promise<void> {
    try {
        await getUnifiedDatabase().logAudit({
            action: 'security.authz_denied',
            userId,
            resourceType: 'websocket',
            resourceId: 'ws remote_relay',
            details: { reason: 'api_key_scope', scope, apiKeyId, actorId: userId },
            ipAddress,
        });
    } catch (e) {
        log.warn(`감사 기록 실패: ${kindOf(e)}`);
    }
}

/** 키를 확인하는 동안의 연결 */
interface Checking {
    /** 그 사이에 바뀐 키와 계정 */
    readonly changed: Set<string>;
    /** 확인을 끝낸다. 먼저 부른 것만 듣는다 */
    readonly settle: (to: Desk | keyof typeof REFUSALS) => void;
}

export class RemoteRelay {
    readonly rooms = new Rooms();
    private readonly wss = new WebSocketServer({
        noServer: true, clientTracking: false, maxPayload: REMOTE_RELAY.MAX_FRAME_BYTES,
    });
    private readonly guard = new WsConnectionGuard();
    private stopped = false;
    /** 키를 확인하는 중인 연결. 서버가 내려가면 여기서 찾아 닫는다 */
    private readonly checking = new Map<Duplex, Checking>();
    /** 도는 키 확인마다 물은 쪽의 주소의 칸 */
    private readonly checks: string[] = [];
    /** 소켓이 아직 다 닫히지 않은 폰. 먼저 붙은 것이 앞에 있다 */
    readonly phones = new Set<Link>();

    private readonly onKeyChanged = ({ apiKeyId, connections, expiresAtMs }: ApiKeyChangedEvent): void => {
        for (const c of this.checking.values()) c.changed.add(`key:${apiKeyId}`);
        if (connections === 'end') this.rooms.endKey(apiKeyId);
        else this.rooms.setKeyExpiry(apiKeyId, expiresAtMs);
    };
    private readonly onUserRevoked = ({ userId }: UserAuthRevokedEvent): void => {
        for (const c of this.checking.values()) c.changed.add(`user:${userId}`);
        this.rooms.endUser(userId);
    };

    constructor() {
        getEventBus().on(API_KEY_CHANGED, this.onKeyChanged);
        getEventBus().on(USER_AUTH_REVOKED, this.onUserRevoked);
    }

    upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
        if (this.stopped) return refuse(socket, 503);
        const { authorization = '' } = req.headers;
        if (authorization.startsWith(BEARER + API_KEY_PREFIX)) {
            return this.upgradeDesk(req, socket, head, authorization.slice(BEARER.length));
        }
        if (!isOwnOrigin(req)) return refuse(socket, 403);
        if (!this.rooms.admitPhone(addressBlock(this.addressOf(req)))) return refuse(socket, 429);
        this.makeWay();
        this.open(req, socket, head, null);
    }

    /**
     * 방에 앉지 않은 폰이 한도에 닿아 있으면 가장 오래된 것을 끊는다. 새 폰을 거절하지 않는다 — 폰은 붙자마자 JOIN 을 보내므로
     * 오래된 것은 보내지 않는 쪽이고, 거절하면 그런 연결로 자리를 채워 다른 폰을 막을 수 있다.
     */
    private makeWay(): void {
        const unseated = [...this.phones].filter((link) => !link.room);
        if (unseated.length < REMOTE_RELAY.PHONES_UNSEATED) return;
        const [oldest] = unseated;
        this.rooms.left(oldest); // 소켓에 받아 둔 글이 있어도 더 보지 않는다
        oldest.wire.cut(); // 이미 닫는 중이던 것도
    }

    /**
     * 접속한 쪽의 주소. 믿는 앞단이 덧붙인 것만 본다 — 오른쪽부터 읽어 믿는 앞단이 아닌 첫 주소다(그 왼쪽은 보낸 쪽이 적어 넣을 수 있다).
     * 거기서부터는 REST 와 같은 규칙이다.
     */
    private addressOf(req: IncomingMessage): string {
        const trusted = getConfig().trustedProxies;
        const hops = [req.headers['x-forwarded-for'] ?? []].flat().join(',').split(',').map((h) => h.trim()).filter(Boolean);
        let address = req.socket.remoteAddress ?? 'unknown';
        while (hops.length > 0 && this.guard.isTrustedProxy(address, trusted)) address = hops.pop() ?? address;
        return clientIpFrom(address, req.headers);
    }

    /** 새로 받지 않고, 붙어 있는 것을 모두 닫는다 */
    stop(): void {
        this.stopped = true;
        getEventBus().off(API_KEY_CHANGED, this.onKeyChanged);
        getEventBus().off(USER_AUTH_REVOKED, this.onUserRevoked);
        for (const { settle } of [...this.checking.values()]) settle(503);
        this.rooms.endAll();
    }

    /** 키를 확인한 뒤에만 소켓으로 바꾼다. 확인이 늦거나 그사이 서버가 내려가면 기다리지 않고 거절한다 */
    private upgradeDesk(req: IncomingMessage, socket: Duplex, head: Buffer, apiKey: string): void {
        const address = this.addressOf(req);
        const block = addressBlock(address);
        if (this.checks.length >= REMOTE_RELAY.CHECKS) return refuse(socket, 503);
        if (this.checks.filter((b) => b === block).length >= REMOTE_RELAY.CHECKS_PER_ADDRESS) return refuse(socket, 429);

        const changed = new Set<string>();
        const settle = (to: Desk | keyof typeof REFUSALS): void => {
            if (!this.checking.delete(socket)) return;
            clearTimeout(late);
            for (const event of LEFT) socket.off(event, gone);
            if (typeof to === 'number') refuse(socket, to);
            else this.open(req, socket, head, to);
        };
        const gone = (): void => settle(503);
        const late = setTimeout(gone, REMOTE_RELAY.CHECK_MS);
        for (const event of LEFT) socket.on(event, gone);
        this.checking.set(socket, { changed, settle });
        this.checks.push(block);
        this.checkDesk(apiKey, address, changed)
            .finally(() => this.checks.splice(this.checks.indexOf(block), 1))
            .then(settle, (e: unknown) => {
                log.warn(`PC 를 붙이지 못함: ${kindOf(e)}`);
                settle(503);
            });
    }

    private async checkDesk(apiKey: string, address: string, changed: ReadonlySet<string>): Promise<Desk | 401 | 403 | 429> {
        const { userId, apiKeyId, apiKeyScopes, tokenExpiresAtMs } = await resolveAuthFromApiKey(apiKey, AUTH_LOG);
        if (!userId || !apiKeyId) return 401;
        const scope = API_KEY_ACCESS.remoteRelay;
        // 전체 권한 키는 받지 않는다. 이 길에는 그것을 위해 만든 키만 붙는다.
        if (!apiKeyScopes?.includes(scope)) {
            void recordDenied(userId, apiKeyId, scope, address);
            return 403;
        }
        // 확인하는 사이에 키나 계정이 바뀌었으면 방금 읽은 것을 믿지 않는다
        if (changed.has(`key:${apiKeyId}`) || changed.has(`user:${userId}`)) return 401;
        if (this.rooms.unjoined(userId) >= REMOTE_RELAY.UNJOINED_PER_USER) return 429;
        return { userId, apiKeyId, expiresAtMs: tokenExpiresAtMs ?? null };
    }

    private open(req: IncomingMessage, socket: Duplex, head: Buffer, desk: Desk | null): void {
        this.wss.handleUpgrade(req, socket, head, (ws) => {
            ws.on('error', () => undefined); // ws 가 스스로 닫는다
            const wire = wireOf(ws);
            const link = this.rooms.add(wire, desk);
            if (!desk) this.phones.add(link);
            // ws 가 스스로 닫는 때(너무 큰 글, 웹소켓의 틀을 어긴 글, 상대가 닫자고 한 때) 소켓이 다 닫히기를
            // 기다리지 않고 자리를 비운다. 너무 큰 글의 번호는 중계의 것으로 바꾼다.
            const close = ws.close.bind(ws);
            ws.close = (code, reason) => {
                close(code === WS_MESSAGE_TOO_BIG ? RELAY_CLOSE.FRAME_TOO_BIG : code, reason);
                this.rooms.closing(link);
            };
            ws.on('message', (data, isBinary) => this.rooms.receive(link, data as Buffer, isBinary));
            ws.on('pong', () => { link.alive = true; });
            ws.on('close', () => {
                this.phones.delete(link);
                this.rooms.left(link);
            });
        });
    }
}

/**
 * 켜져 있을 때만, 채팅 소켓이 받는 upgrade 가운데 중계의 경로를 가로챈다. 다른 경로는 받은 그대로 채팅 소켓에 넘긴다.
 * 꺼져 있으면 채팅 소켓에 손대지 않는다.
 * @returns 서버가 내려갈 때 부를 것. 꺼져 있으면 null
 */
export function attachRemoteRelay(chat: WebSocketServer, enabled: boolean = REMOTE_RELAY.ENABLED): RemoteRelay | null {
    if (!enabled) return null;
    const relay = new RemoteRelay();
    const toChat = chat.handleUpgrade.bind(chat);
    chat.handleUpgrade = (req, socket, head, done) => {
        if (!isRelayPath(req)) return toChat(req, socket, head, done);
        socket.on('error', () => socket.destroy());
        relay.upgrade(req, socket, head);
    };
    return relay;
}
