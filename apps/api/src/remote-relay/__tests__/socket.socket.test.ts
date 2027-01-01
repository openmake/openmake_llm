/**
 * 원격 화면 중계의 소켓 — 진짜 http·ws 서버와 PC·폰 한 쌍. 채팅 소켓은 같은 서버에서 그대로 돈다.
 * 막은 것: API 키 확인(DB), 감사 저장. 기다리는 때는 짧게 바꾼다(실제 값은 rooms.test.ts 가 본다).
 */
jest.mock('../../config/remote-relay', () => {
    const real = jest.requireActual('../../config/remote-relay');
    return { ...real, REMOTE_RELAY: { ...real.REMOTE_RELAY, JOIN_MS: 500, FIRST_FRAME_MS: 900, CLOSE_GRACE_MS: 300 } };
});
let mockOrigin = '';
jest.mock('../../security/cors-policy', () => ({
    isOriginAllowed: (origin?: string) => origin === mockOrigin || origin === 'https://app.example.com',
}));
const mockAudit = jest.fn(async (_e: unknown) => undefined);
jest.mock('../../security/security-audit', () => ({ auditSecurityEvent: (e: unknown) => mockAudit(e) }));
const mockAuth = jest.fn();
jest.mock('../../sockets/ws-auth', () => ({ authenticateWebSocket: (...args: unknown[]) => mockAuth(...args) }));

import { createServer, type IncomingMessage, type Server } from 'http';
import { connect, type AddressInfo, type Socket } from 'net';
import { WebSocket, WebSocketServer } from 'ws';
import { closeServerConnections } from '../../boot/graceful-shutdown';
import { REMOTE_RELAY as LIMITS, RELAY_CLOSE } from '../../config/remote-relay';
import { emitApiKeyChanged, emitUserAuthRevoked, getEventBus, API_KEY_CHANGED, USER_AUTH_REVOKED } from '../../utils/event-bus';
import { attachRemoteRelay, type RemoteRelay } from '../socket';

const ROOM = Buffer.alloc(16, 7);
const HERE = '01810000000101';
const AWAY = '01810000000100';
function pack(kind: number, body: Buffer = Buffer.alloc(0)): Buffer {
    const head = Buffer.from([1, kind, 0, 0, 0, 0]);
    head.writeUInt32BE(body.length, 2);
    return Buffer.concat([head, body]);
}
const KEYS: Record<string, object> = {
    one: { userId: 'u1', apiKeyId: 'k1', apiKeyScopes: ['bridge'], tokenExpiresAtMs: null },
    two: { userId: 'u2', apiKeyId: 'k2', apiKeyScopes: ['bridge'], tokenExpiresAtMs: null },
    chat: { userId: 'u3', apiKeyId: 'k3', apiKeyScopes: ['chat'], tokenExpiresAtMs: null },
    login: { userId: 'u4', tokenExpiresAtMs: null },
};

let server: Server;
let chat: WebSocketServer;
let relay: RemoteRelay | null;
let port: number;
const clients: WebSocket[] = [];

async function start(enabled: boolean): Promise<void> {
    server = createServer();
    chat = new WebSocketServer({ server });
    chat.on('connection', (ws, req) => ws.send(`chat ${req.url}`));
    relay = attachRemoteRelay(chat, enabled);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
    mockOrigin = `http://127.0.0.1:${port}`;
}
beforeEach(async () => {
    jest.clearAllMocks();
    mockAuth.mockImplementation(async (req: IncomingMessage) => {
        await new Promise((r) => setTimeout(r, 20));
        return KEYS[(req.headers.authorization ?? '').replace('Bearer omk_live_', '')] ?? { userId: null, tokenExpiresAtMs: null };
    });
    await start(true);
});
afterEach(async () => {
    relay?.stop();
    for (const c of clients) c.terminate();
    clients.length = 0;
    await closeServerConnections(server, chat, 200);
    if (relay) expect(relay.rooms.size()).toEqual({ links: 0, rooms: 0, users: 0, addresses: 0, ticking: false });
    expect(getEventBus().listenerCount(API_KEY_CHANGED)).toBe(0);
    expect(getEventBus().listenerCount(USER_AUTH_REVOKED)).toBe(0);
});

interface Client { ws: WebSocket; got: string[]; closed: Promise<number>; refused: Promise<number>; open: Promise<void> }
function dial(headers: Record<string, string>, path: string = LIMITS.PATH): Client {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    clients.push(ws);
    const got: string[] = [];
    ws.on('message', (d, binary) => got.push(binary ? (d as Buffer).toString('hex') : d.toString()));
    ws.on('error', () => undefined);
    return {
        ws, got,
        closed: new Promise((r) => ws.on('close', (code) => r(code))),
        refused: new Promise((r) => ws.on('unexpected-response', (_q, res) => { r(res.statusCode ?? 0); ws.terminate(); })),
        open: new Promise((r) => ws.on('open', () => r())),
    };
}
const dialPc = (key = 'one') => dial({ authorization: `Bearer omk_live_${key}` });
const dialPhone = (origin = mockOrigin) => dial({ origin });
async function until(cond: () => boolean): Promise<void> {
    for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(cond()).toBe(true);
}
async function seat(client: Client, room = ROOM): Promise<Client> {
    await client.open;
    client.ws.send(pack(0x80, room));
    return client;
}
async function seatPc(key = 'one'): Promise<Client> {
    const before = relay!.rooms.size().rooms;
    const pc = await seat(dialPc(key));
    await until(() => relay!.rooms.size().rooms === before + 1);
    return pc;
}
async function pair() {
    const pc = await seatPc();
    const phone = await seat(dialPhone());
    await until(() => pc.got.length === 1 && phone.got.length === 1);
    expect([pc.got, phone.got]).toEqual([[HERE], [HERE]]);
    return { pc, phone };
}

describe('붙기', () => {
    it('PC 와 폰이 붙어 묶음을 받은 차례대로 나른다', async () => {
        const { pc, phone } = await pair();
        const up = Array.from({ length: 40 }, (_, i) => pack(0x10, Buffer.alloc(1 + i * 50, i)));
        for (const f of up) phone.ws.send(f);
        const down = pack(0x02, Buffer.alloc(LIMITS.MAX_FRAME_BYTES - 6, 9));
        pc.ws.send(down);
        await until(() => pc.got.length === 41 && phone.got.length === 2);
        expect(pc.got.slice(1)).toEqual(up.map((f) => f.toString('hex')));
        expect(phone.got[1]).toBe(down.toString('hex'));
    });

    it('폰의 길은 키를 확인하지 않는다', async () => {
        await seat(dial({ origin: mockOrigin, cookie: 'auth_token=x' }));
        expect(mockAuth).not.toHaveBeenCalled();
    });

    it.each([['남의 사이트', 'https://evil.example.com'], ['허락했지만 이 서버가 아닌 출처', 'https://app.example.com']])(
        '%s 에서 온 폰은 거절한다', async (_name, origin) => {
            await expect(dialPhone(origin).refused).resolves.toBe(403);
        });

    it('Origin 이 없거나 허락한 출처가 아닌 폰은 거절한다', async () => {
        await expect(dial({}).refused).resolves.toBe(403);
        await expect(dialPhone(mockOrigin.replace('http:', 'https:')).refused).resolves.toBe(403);
    });

    it('PC 는 bridge 스코프의 API 키만', async () => {
        await expect(dialPc('unknown').refused).resolves.toBe(401);
        await expect(dialPc('login').refused).resolves.toBe(401);
        await expect(dialPc('chat').refused).resolves.toBe(403);
        expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u3', resourceId: 'ws remote_relay' }));
        // 로그인 토큰은 PC 의 길이 아니다
        await expect(dial({ authorization: 'Bearer a.b.c' }).refused).resolves.toBe(403);
        expect(relay!.rooms.size().links).toBe(0);
    });

    it('키를 확인하는 사이에 끝난 키와 계정은 받지 않는다', async () => {
        const byKey = dialPc();
        await until(() => mockAuth.mock.calls.length === 1);
        emitApiKeyChanged({ apiKeyId: 'k1', connections: 'end', expiresAtMs: null });
        await expect(byKey.refused).resolves.toBe(401);
        const byUser = dialPc();
        await until(() => mockAuth.mock.calls.length === 2);
        emitUserAuthRevoked({ userId: 'u1', reason: 'account_disabled' });
        await expect(byUser.refused).resolves.toBe(401);
        await seatPc();
    });

    it('없는 방에는 4404', async () => {
        await seatPc();
        await expect((await seat(dialPhone(), Buffer.alloc(16, 8))).closed).resolves.toBe(RELAY_CLOSE.NO_ROOM);
    });

    it('다른 계정의 방에는 PC 로 붙지 못한다', async () => {
        const { pc, phone } = await pair();
        await expect((await seat(dialPc('two'))).closed).resolves.toBe(RELAY_CLOSE.ROOM_TAKEN);
        phone.ws.send(pack(0x01));
        await until(() => pc.got.length === 2);
    });

    it('새 폰이 앞 폰의 자리에 앉는다', async () => {
        const { pc, phone } = await pair();
        const next = await seat(dialPhone());
        await expect(phone.closed).resolves.toBe(RELAY_CLOSE.SEAT_LOST);
        await until(() => pc.got.length === 3 && next.got.length === 1);
        expect(pc.got).toEqual([HERE, AWAY, HERE]);
    });

    it('한 주소에서 30번을 넘으면 4429', async () => {
        for (let i = 0; i < 30; i++) expect(relay!.rooms.admitPhone('127.0.0.1')).toBe(true);
        await expect(dialPhone().closed).resolves.toBe(RELAY_CLOSE.TOO_MANY);
        await seatPc(); // PC 는 세지 않는다
    });
});

describe('끊기', () => {
    it('모르는 종류와 텍스트 프레임', async () => {
        const { pc, phone } = await pair();
        phone.ws.send(pack(0x05));
        await expect(phone.closed).resolves.toBe(RELAY_CLOSE.BAD_FRAME);
        await until(() => pc.got.length === 2);
        expect(pc.got[1]).toBe(AWAY);
        pc.ws.send('text');
        await expect(pc.closed).resolves.toBe(RELAY_CLOSE.BAD_FRAME);
    });

    it('큰 묶음은 다 받기 전에 4413', async () => {
        const { pc, phone } = await pair();
        phone.ws.send(pack(0x10, Buffer.alloc(LIMITS.MAX_FRAME_BYTES)));
        await expect(phone.closed).resolves.toBe(RELAY_CLOSE.FRAME_TOO_BIG);
        await until(() => pc.got.length === 2);
        expect(pc.got).toEqual([HERE, AWAY]);
    });

    it('JOIN 과 첫 묶음을 기다리는 때', async () => {
        await seatPc();
        const silent = dialPhone();
        const joined = await seat(dialPhone());
        await expect(silent.closed).resolves.toBe(RELAY_CLOSE.TOO_LATE);
        expect(joined.got).toEqual([HERE]);
        await expect(joined.closed).resolves.toBe(RELAY_CLOSE.TOO_LATE);
    });

    it('PC 가 끊기면 폰은 떠남을 알고 4404 로 닫힌다', async () => {
        const { pc, phone } = await pair();
        pc.ws.terminate();
        await expect(phone.closed).resolves.toBe(RELAY_CLOSE.NO_ROOM);
        expect(phone.got).toEqual([HERE, AWAY]);
    });

    it('닫자고 한 쪽이 소켓을 놓지 않아도 자리는 바로 빈다', async () => {
        const { pc } = await pair();
        // 날 소켓으로 붙어 닫는 글만 보내고 그대로 있는다
        const taken = new Promise<Socket>((r) => server.once('connection', r));
        const raw = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
        raw.on('error', () => undefined);
        raw.write(`GET ${LIMITS.PATH} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${mockOrigin}\r\nConnection: Upgrade\r\n`
            + `Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\n\r\n`);
        const masked = (op: number, body: Buffer) => Buffer.concat([Buffer.from([0x80 | op, 0x80 | body.length, 0, 0, 0, 0]), body]);
        raw.write(Buffer.concat([masked(2, pack(0x80, ROOM)), masked(2, pack(0x01))]));
        await until(() => pc.got.length === 4);
        raw.write(masked(8, Buffer.from([0x03, 0xe8])));
        await until(() => pc.got.length === 5);
        expect(pc.got).toEqual([HERE, AWAY, HERE, pack(0x01).toString('hex'), AWAY]);
        const onServer = await taken;
        await until(() => onServer.destroyed);
        raw.destroy();
    });

    it('키가 끝나면 그 PC 와 방을 닫는다', async () => {
        const { pc, phone } = await pair();
        emitApiKeyChanged({ apiKeyId: 'k1', connections: 'end', expiresAtMs: null });
        await expect(pc.closed).resolves.toBe(RELAY_CLOSE.REVOKED);
        await expect(phone.closed).resolves.toBe(RELAY_CLOSE.NO_ROOM);
    });

    it('계정이 끝나면 그 PC 와 방을 닫는다', async () => {
        const { pc } = await pair();
        emitUserAuthRevoked({ userId: 'u1', reason: 'account_disabled' });
        await expect(pc.closed).resolves.toBe(RELAY_CLOSE.REVOKED);
    });

    it('서버가 내려가면 모두 닫고, 붙는 중이던 것은 받지 않는다', async () => {
        const { pc, phone } = await pair();
        const late = dialPc('two');
        await until(() => mockAuth.mock.calls.length === 2);
        relay!.stop();
        const down = closeServerConnections(server, chat, 5_000);
        await expect(Promise.all([pc.closed, phone.closed, late.refused])).resolves.toEqual([1001, 1001, 503]);
        await down;
    });
});

describe('같은 서버의 채팅 소켓', () => {
    it.each([true, false])('중계의 경로가 아니면 채팅 소켓이 받는다 (켜짐: %s)', async (enabled) => {
        relay?.stop();
        await closeServerConnections(server, chat, 200);
        await start(enabled);
        for (const path of ['/', '/?lang=en', `${LIMITS.PATH}/`, `${LIMITS.PATH}x`, '/?next=/api/remote/ws', '//', '/%zz']) {
            const client = dial({}, path);
            await until(() => client.got.length === 1);
            expect(client.got).toEqual([`chat ${path}`]);
        }
        expect(chat.clients.size).toBe(7);
    });

    it('꺼져 있으면 중계의 경로는 없는 것이고, 방도 타이머도 듣는 것도 없다', async () => {
        relay?.stop();
        await closeServerConnections(server, chat, 200);
        await start(false);
        expect(relay).toBeNull();
        for (const headers of [{ authorization: 'Bearer omk_live_one' }, { origin: mockOrigin }, {}]) {
            await expect(dial(headers as Record<string, string>).refused).resolves.toBe(404);
            await expect(dial(headers as Record<string, string>, `${LIMITS.PATH}?a=1`).refused).resolves.toBe(404);
        }
        expect(mockAuth).not.toHaveBeenCalled();
        expect(chat.clients.size).toBe(0);
        expect(getEventBus().listenerCount(API_KEY_CHANGED)).toBe(0);
    });
});
