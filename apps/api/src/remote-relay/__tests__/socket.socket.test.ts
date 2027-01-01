/**
 * 원격 화면 중계의 소켓 — 진짜 http·ws 서버와 PC·폰 한 쌍. 채팅 소켓은 같은 서버에서 그대로 돈다.
 * 키의 확인은 진짜 함수로 한다. 막은 것: DB, 로그인 토큰의 확인(불리면 안 된다), 감사 저장. 기다리는 때는 짧게 바꾼다(실제 값은 rooms.test.ts 가 본다).
 */
jest.mock('../../config/remote-relay', () => {
    const real = jest.requireActual('../../config/remote-relay');
    return { ...real, REMOTE_RELAY: { ...real.REMOTE_RELAY, JOIN_MS: 500, FIRST_FRAME_MS: 900, CHECK_MS: 400, CLOSE_GRACE_MS: 300, PHONES_UNSEATED: 6, CHANGED_IDS: 20 } };
});
let mockOrigin = '';
jest.mock('../../security/cors-policy', () => ({
    isOriginAllowed: (origin?: string) => origin === mockOrigin || (!!origin && !origin.includes('evil')),
}));
const mockAudit = jest.fn(async (_e: unknown): Promise<void> => undefined);
const mockUsage = jest.fn(async (): Promise<void> => undefined);
const mockKey = jest.fn();
jest.mock('../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getApiKeyByHash: (hash: string) => mockKey(hash),
        getUserById: async (id: string) => ({ id, role: 'user', is_active: id !== 'u5' }),
        recordApiKeyUsage: () => mockUsage(),
        logAudit: (e: unknown) => mockAudit(e),
    }),
}));
jest.mock('../../auth/api-key-utils', () => ({
    API_KEY_PREFIX: 'omk_live_', isValidApiKeyFormat: () => true, hashApiKey: (k: string) => k.replace('omk_live_', ''),
}));
const mockToken = jest.fn();
jest.mock('../../auth', () => ({ verifyToken: (t: string) => mockToken(t) }));

import { createServer, type Server } from 'http';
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
const keyOf = (user_id: string, id: string, scopes: string[], more: object = {}) => ({ id, user_id, scopes, is_active: true, ...more });
const KEYS: Record<string, object> = {
    one: keyOf('u1', 'k1', ['bridge']),
    two: keyOf('u2', 'k2', ['bridge', 'chat']),
    chat: keyOf('u3', 'k3', ['chat']),
    all: keyOf('u4', 'k4', ['*']),
    gone: keyOf('u5', 'k5', ['bridge']),
    off: keyOf('u1', 'k6', ['bridge'], { is_active: false }),
    old: keyOf('u1', 'k7', ['bridge'], { expires_at: new Date(Date.now() - 1_000).toISOString() }),
};

let server: Server;
let chat: WebSocketServer;
let relay: RemoteRelay | null;
let port: number;
const clients: WebSocket[] = [];
const clientSockets: Socket[] = [];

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
    mockKey.mockImplementation(async (hash: string) => {
        await new Promise((r) => setTimeout(r, 20));
        return KEYS[hash];
    });
    await start(true);
});
afterEach(async () => {
    relay?.stop();
    for (const c of clients) c.terminate();
    clients.length = 0;
    for (const raw of clientSockets.splice(0)) raw.destroy();
    await closeServerConnections(server, chat, 200);
    if (relay) expect(relay.rooms.size()).toEqual({ links: 0, rooms: 0, users: 0, addresses: 0, networks: 0, ticking: false });
    await until(() => !relay || (relay.phones.size === 0 && relay.pcs.size === 0));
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
/** 키의 확인을 기다리는 소켓의 수 */
const waitingOf = (r: RemoteRelay) => (r as unknown as { checking: Map<unknown, unknown> }).checking.size;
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
        expect(mockKey).not.toHaveBeenCalled();
        expect(mockToken).not.toHaveBeenCalled();
    });

    it('PC 는 Authorization 의 키로만 확인한다. 함께 온 쿠키는 읽지 않는다', async () => {
        for (const cookie of ['auth_token=omk_live_two', 'auth_token=omk_live_unknown', 'auth_token=a.b.c', 'a=b; auth_token=']) {
            mockKey.mockClear();
            const pc = await seat(dial({ authorization: 'Bearer omk_live_one', cookie }));
            await until(() => relay!.rooms.size().rooms === 1);
            expect(mockKey.mock.calls).toEqual([['one']]);
            emitUserAuthRevoked({ userId: 'u1', reason: 'account_disabled' }); // 키의 주인의 것이다
            await expect(pc.closed).resolves.toBe(RELAY_CLOSE.REVOKED);
        }
        // 키가 쿠키에만 있으면 PC 의 길이 아니다
        await expect(dial({ cookie: 'auth_token=omk_live_one' }).refused).resolves.toBe(403);
        expect(mockToken).not.toHaveBeenCalled();
    });

    it.each([['남의 사이트', 'https://evil.example.com'], ['허락했지만 이 서버가 아닌 출처', 'https://app.example.com']])(
        '%s 에서 온 폰은 거절한다', async (_name, origin) => {
            await expect(dialPhone(origin).refused).resolves.toBe(403);
        });

    it('Origin 이 없거나 허락한 출처가 아닌 폰은 거절한다', async () => {
        await expect(dial({}).refused).resolves.toBe(403);
        for (const scheme of ['https', 'ws', 'HTTPS']) {
            await expect(dialPhone(mockOrigin.replace('http', scheme)).refused).resolves.toBe(403);
        }
    });

    it('밖의 주소에서는 허락한 출처여도 https 여야 한다', async () => {
        const at = (host: string, origin: string) => dial({ host, origin });
        await at('app.example.com', 'https://app.example.com').open;
        await expect(at('evil.example.com', 'https://evil.example.com').refused).resolves.toBe(403);
        for (const [host, origin] of [
            ['app.example.com', 'http://app.example.com'],
            ['app.example.com:443', 'https://app.example.com'],
            ['localhost.example.com', 'http://localhost.example.com'],
            ['127.0.0.1.example.com', 'http://127.0.0.1.example.com'],
        ]) await expect(at(host, origin).refused).resolves.toBe(403);
    });

    it('PC 는 bridge 스코프의 API 키만', async () => {
        await expect(dialPc('unknown').refused).resolves.toBe(401);
        for (const key of ['gone', 'off', 'old']) await expect(dialPc(key).refused).resolves.toBe(401);
        await expect(dialPc('chat').refused).resolves.toBe(403);
        // 전체 권한 키도 이 길의 것이 아니다
        await expect(dialPc('all').refused).resolves.toBe(403);
        expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u3', resourceId: 'ws remote_relay' }));
        // 로그인 토큰은 PC 의 길이 아니다
        await expect(dial({ authorization: 'Bearer a.b.c' }).refused).resolves.toBe(403);
        expect(relay!.rooms.size().links).toBe(0);
    });

    it('키를 확인하는 사이에 끝난 키와 계정은 받지 않는다', async () => {
        const byKey = dialPc();
        await until(() => mockKey.mock.calls.length === 1);
        emitApiKeyChanged({ apiKeyId: 'k1', connections: 'end', expiresAtMs: null });
        await expect(byKey.refused).resolves.toBe(401);
        const byUser = dialPc();
        await until(() => mockKey.mock.calls.length === 2);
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

    it('한 주소에서 30번을 넘으면 소켓으로 바꾸지 않고 거절한다', async () => {
        for (let i = 0; i < 30; i++) expect(relay!.rooms.admitPhone('127.0.0.1')).toBe(true);
        await expect(dialPhone().refused).resolves.toBe(429);
        expect(relay!.rooms.size().links).toBe(0);
        await seatPc(); // PC 는 세지 않는다
    });

    const phoneFrom = (i: number): Client => dial({ origin: mockOrigin, 'x-forwarded-for': `203.0.113.${i}` });
    /** 닫자는 말에 답하지 않는 폰. 붙인 뒤 어긋난 글을 보내 중계가 닫게 한다 */
    async function mutePhones(n: number, address = (i: number) => `198.51.100.${i}`): Promise<Socket[]> {
        const mute: Socket[] = [];
        for (let i = 0; i < n; i++) {
            const raw = connect(port, '127.0.0.1');
            raw.on('error', () => undefined);
            raw.write(`GET ${LIMITS.PATH} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${mockOrigin}\r\nConnection: Upgrade\r\n`
                + `X-Forwarded-For: ${address(i)}\r\n`
                + 'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
            mute.push(raw);
            await until(() => relay!.phones.size === i + 1);
        }
        // 틀이 어긋난 글(가린 글 'x')
        for (const raw of mute) raw.write(Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x78]));
        await until(() => relay!.rooms.size().links === 0);
        expect(relay!.phones.size).toBe(n); // 아직 닫히지 않았으므로 센다
        return mute;
    }

    it('앉지 않은 폰이 한도에 닿으면 새 폰을 받지 않는다. JOIN 을 기다리는 폰은 그대로 앉는다', async () => {
        const { pc, phone } = await pair();
        const waiting = Array.from({ length: LIMITS.PHONES_UNSEATED }, (_, i) => phoneFrom(i));
        await Promise.all(waiting.map((c) => c.open));
        await expect(Promise.all([phoneFrom(100).refused, phoneFrom(101).refused])).resolves.toEqual([503, 503]);
        expect(waiting.map((c) => c.ws.readyState)).toEqual(waiting.map(() => WebSocket.OPEN));
        expect(relay!.phones.size).toBe(1 + LIMITS.PHONES_UNSEATED);
        phone.ws.send(pack(0x01));
        await until(() => pc.got.length === 2);
        // 먼저 온 폰이 앉으면 자리가 하나 빈다
        await seat(waiting[0]);
        await until(() => waiting[0].got.length === 1);
        await expect(phone.closed).resolves.toBe(RELAY_CLOSE.SEAT_LOST);
        await phoneFrom(102).open;
    });

    it('한 주소에서 JOIN 을 기다리는 폰은 4까지. 앉거나 떠나면 다시 받는다', async () => {
        await seatPc();
        const waiting = Array.from({ length: LIMITS.PHONES_UNSEATED_PER_ADDRESS }, () => phoneFrom(1));
        await Promise.all(waiting.map((c) => c.open));
        await expect(phoneFrom(1).refused).resolves.toBe(429);
        await phoneFrom(2).open;
        await seat(waiting[0]);
        await until(() => waiting[0].got.length === 1);
        await phoneFrom(1).open;
        await expect(phoneFrom(1).refused).resolves.toBe(429);
    });

    it('가득 차면 닫히는 중인 소켓을 끊어 자리를 낸다. 한꺼번에 와도 한도를 넘지 않는다', async () => {
        const mute = await mutePhones(LIMITS.PHONES_UNSEATED);
        const cut = Promise.all(mute.map((raw) => new Promise((done) => { raw.on('close', done); raw.resume(); })));
        const cuts = [...relay!.phones.keys()].map((link) => jest.spyOn(link.wire, 'cut'));
        let most = 0;
        const upgrade = relay!.upgrade.bind(relay);
        relay!.upgrade = (...args) => { upgrade(...args); most = Math.max(most, relay!.phones.size, relay!.rooms.size().links); };
        const come = Array.from({ length: LIMITS.PHONES_UNSEATED + 3 }, (_, i) => phoneFrom(i));
        const got = await Promise.all(come.map((c) => Promise.race([c.open.then(() => 101), c.refused])));
        expect(got.filter((n) => n === 101)).toHaveLength(LIMITS.PHONES_UNSEATED);
        expect(got.filter((n) => n === 503)).toHaveLength(3);
        expect(most).toBe(LIMITS.PHONES_UNSEATED);
        expect(cuts.map((c) => c.mock.calls.length)).toEqual(mute.map(() => 1));
        await cut;
        expect(relay!.phones.size).toBe(LIMITS.PHONES_UNSEATED);
    });

    it('기다리는 폰이 가득 찬 사이 앉은 폰이 여럿 끝나도 한도를 넘지 않는다. 기다리는 폰은 그대로다', async () => {
        const other = Buffer.alloc(ROOM.length, 9);
        const seated: Client[] = [];
        for (const [key, room] of [['one', ROOM], ['two', other]] as const) {
            await seat(dialPc(key), room);
            await until(() => relay!.rooms.size().rooms === seated.length + 1);
            const phone = await seat(phoneFrom(200 + seated.length), room);
            await until(() => phone.got.length === 1);
            seated.push(phone);
        }
        const waiting = Array.from({ length: LIMITS.PHONES_UNSEATED }, (_, i) => phoneFrom(i));
        await Promise.all(waiting.map((c) => c.open));
        expect(relay!.phones.size).toBe(LIMITS.PHONES_UNSEATED + 2);
        for (const phone of seated) phone.ws.pause(); // 닫자는 말에 답하지 않는다
        relay!.rooms.endUser('u1');
        relay!.rooms.endUser('u2');
        expect(relay!.phones.size).toBe(LIMITS.PHONES_UNSEATED);
        expect(waiting.map((c) => c.ws.readyState)).toEqual(waiting.map(() => WebSocket.OPEN));
        for (const phone of seated) phone.ws.resume();
        await Promise.all(seated.map((phone) => phone.closed));
    });

    it('서버가 내려갈 때는 한도를 넘어도 끊지 않고 모두에게 번호를 보낸다', async () => {
        const { pc, phone } = await pair();
        const waiting = Array.from({ length: LIMITS.PHONES_UNSEATED }, (_, i) => phoneFrom(i));
        await Promise.all(waiting.map((c) => c.open));
        const cuts = [...relay!.phones.keys(), ...relay!.pcs].map((link) => jest.spyOn(link.wire, 'cut'));
        relay!.stop();
        expect(cuts.map((c) => c.mock.calls.length)).toEqual(cuts.map(() => 0));
        const codes = await Promise.all([pc, phone, ...waiting].map((c) => c.closed));
        expect(new Set(codes)).toEqual(new Set([RELAY_CLOSE.SHUTDOWN]));
    });

    it('거절한 것은 주소의 횟수로 세지 않는다', async () => {
        const counted = () => (relay!.rooms as unknown as { phonesFrom: Map<string, number[]>; phonesFromNetwork: Map<string, number[]> });
        const sums = () => [counted().phonesFrom, counted().phonesFromNetwork].map((m) => [...m.values()].reduce((n, times) => n + times.length, 0));
        const mine = Array.from({ length: LIMITS.PHONES_UNSEATED_PER_ADDRESS }, () => phoneFrom(1));
        await Promise.all(mine.map((c) => c.open));
        await expect(phoneFrom(1).refused).resolves.toBe(429);
        expect(sums()).toEqual([mine.length, mine.length]);
        const rest = Array.from({ length: LIMITS.PHONES_UNSEATED - mine.length }, (_, i) => phoneFrom(i + 2));
        await Promise.all(rest.map((c) => c.open));
        await expect(phoneFrom(200).refused).resolves.toBe(503);
        expect(sums()).toEqual([LIMITS.PHONES_UNSEATED, LIMITS.PHONES_UNSEATED]);
    });

    it('닫히는 중인 소켓은 주소의 몫으로 세지 않는다', async () => {
        const mute = await mutePhones(LIMITS.PHONES_UNSEATED_PER_ADDRESS, () => '203.0.113.1');
        await phoneFrom(1).open;
        for (const raw of mute) raw.destroy();
    });

    it('웹소켓으로 바꿀 수 없는 요청은 세지도, 아무것도 끊지도 않는다', async () => {
        const mute = await mutePhones(LIMITS.PHONES_UNSEATED);
        const before = relay!.rooms.size().addresses;
        const raw = connect(port, '127.0.0.1');
        const answer = new Promise<string>((done) => raw.on('data', (d) => done(d.toString())));
        raw.write(`GET ${LIMITS.PATH} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${mockOrigin}\r\nConnection: Upgrade\r\n`
            + 'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nX-Forwarded-For: 203.0.113.1\r\n\r\n');
        expect(await answer).toMatch(/^HTTP\/1\.1 400 /);
        expect(relay!.phones.size).toBe(LIMITS.PHONES_UNSEATED);
        expect(relay!.rooms.size().addresses).toBe(before);
        for (const s of [...mute, raw]) s.destroy();
    });

    it('주소는 믿는 앞단이 적은 것이다. 보낸 쪽이 적어 넣은 것으로 바뀌지 않는다', async () => {
        for (let i = 0; i < 30; i++) expect(relay!.rooms.admitPhone('203.0.113.7')).toBe(true);
        const from = (forwarded: string) => dial({ origin: mockOrigin, 'x-forwarded-for': forwarded });
        await expect(from('203.0.113.7').refused).resolves.toBe(429);
        await expect(from('198.51.100.1, 203.0.113.7').refused).resolves.toBe(429);
        await expect(from('198.51.100.1,203.0.113.7, 127.0.0.1').refused).resolves.toBe(429);
        await from('203.0.113.7, 198.51.100.1').open;
        await dialPhone().open;
    });

    it('함께 도는 키 확인은 주소마다, 모두 합쳐 한도가 있고, 기다리던 쪽이 떠나도 조회가 끝나야 자리가 빈다', async () => {
        const ends: (() => void)[] = [];
        mockKey.mockImplementation(() => new Promise((r) => { ends.push(() => r(undefined)); }));
        const from = (address: string) => dial({ authorization: 'Bearer omk_live_one', 'x-forwarded-for': address });
        const first = Array.from({ length: LIMITS.CHECKS_PER_ADDRESS }, () => from('203.0.113.1'));
        await until(() => ends.length === LIMITS.CHECKS_PER_ADDRESS);
        await expect(from('203.0.113.1').refused).resolves.toBe(429);
        // 떠난 것과 늦은 것 둘 다 조회가 도는 동안에는 센다
        first[0].ws.terminate();
        await expect(Promise.all(first.slice(1).map((c) => c.refused))).resolves.toEqual([503, 503, 503]);
        await expect(from('203.0.113.1').refused).resolves.toBe(429);

        for (let i = LIMITS.CHECKS_PER_ADDRESS; i < LIMITS.CHECKS; i++) from(`203.0.113.${1 + Math.floor(i / LIMITS.CHECKS_PER_ADDRESS)}`);
        await until(() => ends.length === LIMITS.CHECKS);
        await expect(from('198.51.100.9').refused).resolves.toBe(503);
        expect(mockKey.mock.calls.length).toBe(LIMITS.CHECKS);
        // 끝난 만큼만 빈다
        ends[0]();
        await new Promise((r) => setTimeout(r, 20));
        from('203.0.113.1');
        await until(() => ends.length === LIMITS.CHECKS + 1);
        await expect(from('198.51.100.9').refused).resolves.toBe(503);
        expect(ends).toHaveLength(LIMITS.CHECKS + 1); // 늦어서 거절된 것이 아니라 묻지 않고 거절했다
        // 조회가 실패해도 자리가 빈다
        for (const end of ends) end();
        mockKey.mockImplementation(async () => { throw new Error('DB'); });
        await new Promise((r) => setTimeout(r, 20));
        for (let i = 0; i < LIMITS.CHECKS + 1; i++) await expect(dialPc().refused).resolves.toBe(401);
        mockKey.mockImplementation(async (hash: string) => KEYS[hash]);
        await seatPc();
    });

    it.each<[string, (s: Socket) => void]>([
        ['끊고 떠남', (s) => s.resetAndDestroy()],
        ['말을 마치고 떠남', (s) => s.end()],
        ['답을 받기 전에 먼저 보냄', (s) => s.write(pack(0x80, ROOM))],
    ])('확인을 기다리다 %s — 바로 잊고, 끝난 확인은 쓰이지 않는다', async (_name, leave) => {
        let finish = (_k: object): void => undefined;
        mockKey.mockImplementation(() => new Promise((r) => { finish = r; }));
        const s = connect(port, '127.0.0.1');
        s.on('error', () => undefined);
        const gone = new Promise<void>((r) => s.on('close', () => r()));
        s.on('data', () => undefined);
        s.write(`GET ${LIMITS.PATH} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n`
            + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nAuthorization: Bearer omk_live_one\r\n\r\n');
        await until(() => mockKey.mock.calls.length === 1);
        const from = Date.now();
        leave(s);
        await until(() => waitingOf(relay!) === 0);
        await gone;
        expect(Date.now() - from).toBeLessThan(LIMITS.CHECK_MS - 100);
        finish(KEYS.one);
        await new Promise((r) => setTimeout(r, 30));
        expect(relay!.rooms.size().links).toBe(0);
    });

    it('늦게 끝난 확인은 쓰이지 않는다', async () => {
        let finish = (_k: object): void => undefined;
        mockKey.mockImplementation(() => new Promise((r) => { finish = r; }));
        await expect(dialPc().refused).resolves.toBe(503);
        finish(KEYS.one);
        await new Promise((r) => setTimeout(r, 30));
        expect(relay!.rooms.size().links).toBe(0);
    });

    it('한 사용자의 PC 가 JOIN 없이 쌓이지 않는다', async () => {
        await seatPc();
        const idle = Array.from({ length: LIMITS.UNJOINED_PER_USER }, () => dialPc());
        await Promise.all(idle.map((c) => c.open));
        await expect(dialPc().refused).resolves.toBe(429);
        await dialPc('two').open;
        await Promise.all(idle.map((c) => c.closed));
        await dialPc().open;
    });

    it('붙었다 끊기를 되풀이해도 한 사용자의 닫히는 중인 PC 소켓은 4까지. 오래된 것부터 끊고 다른 사용자의 것은 그대로 둔다', async () => {
        /** 닫자는 말에 답하지 않는 PC. 붙인 뒤 어긋난 글을 보내 중계가 닫게 한다 */
        const mutePc = async (key: string): Promise<{ raw: Socket; isCut: () => boolean }> => {
            const raw = connect(port, '127.0.0.1');
            clientSockets.push(raw);
            let isCut = false;
            raw.on('error', () => undefined).on('close', () => { isCut = true; }).resume();
            const links = relay!.rooms.size().links;
            raw.write(`GET ${LIMITS.PATH} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer omk_live_${key}\r\nConnection: Upgrade\r\n`
                + 'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
            await until(() => relay!.rooms.size().links === links + 1);
            raw.write(Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x78]));
            await until(() => relay!.rooms.size().links === links);
            return { raw, isCut: () => isCut };
        };
        const other = await mutePc('two');
        const mine: Awaited<ReturnType<typeof mutePc>>[] = [];
        for (let i = 0; i < LIMITS.CLOSING_PER_USER + 2; i++) mine.push(await mutePc('one'));
        // 다음 PC 가 오기를 기다리지 않는다
        expect(relay!.pcs.size).toBe(1 + LIMITS.CLOSING_PER_USER);
        await until(() => mine[1].isCut());
        expect([other, ...mine].map((m) => m.isCut())).toEqual([false, true, true, ...mine.slice(2).map(() => false)]);
        const seated = await seatPc();
        expect(relay!.pcs.size).toBe(1 + LIMITS.CLOSING_PER_USER + 1);
        expect(seated.ws.readyState).toBe(WebSocket.OPEN);
    });

    it('한 사용자의 확인이 한꺼번에 끝나도 JOIN 없는 PC 는 4까지', async () => {
        const idle = Array.from({ length: LIMITS.UNJOINED_PER_USER - 1 }, () => dialPc());
        await Promise.all(idle.map((c) => c.open));
        const ends: (() => void)[] = [];
        mockKey.mockImplementation(() => new Promise((r) => { ends.push(() => r(KEYS.one)); }));
        const late = Array.from({ length: 3 }, () => dialPc());
        await until(() => ends.length === 3);
        for (const end of ends) end();
        const got = await Promise.all(late.map((c) => Promise.race([c.open.then(() => 101), c.refused])));
        expect(got.sort()).toEqual([101, 429, 429]);
        expect(relay!.rooms.unjoined('u1')).toBe(LIMITS.UNJOINED_PER_USER);
    });

    it.each([['감사 기록', mockAudit, 'chat', 403], ['사용 기록', mockUsage, 'one', 101]] as const)(
        '%s 의 저장이 끝나지 않은 확인도 센다', async (_name, save, key, answer) => {
            const ends: (() => void)[] = [];
            const slow = () => new Promise<void>((r) => { ends.push(r); });
            for (let i = 0; i < LIMITS.CHECKS_PER_ADDRESS; i++) {
                save.mockImplementationOnce(slow);
                const c = dialPc(key); // 답은 저장을 기다리지 않는다
                await expect(Promise.race([c.open.then(() => 101), c.refused])).resolves.toBe(answer);
            }
            await until(() => ends.length === LIMITS.CHECKS_PER_ADDRESS);
            mockKey.mockClear();
            await expect(dialPc('two').refused).resolves.toBe(429);
            expect(mockKey).not.toHaveBeenCalled();
            ends[0]();
            await new Promise((r) => setTimeout(r, 20));
            await dialPc('two').open;
            for (const end of ends) end();
        });

    it('확인하는 사이에 바뀐 것을 다 적어 둘 수 없으면 그 확인을 그만둔다', async () => {
        let finish = (_k: object): void => undefined;
        mockKey.mockImplementation(() => new Promise((r) => { finish = r; }));
        const pc = dialPc();
        await until(() => mockKey.mock.calls.length === 1);
        const change = (i: number) => emitApiKeyChanged({ apiKeyId: `other-${i}`, connections: 'end', expiresAtMs: null });
        for (let i = 0; i < LIMITS.CHANGED_IDS; i++) change(i);
        expect(waitingOf(relay!)).toBe(1);
        change(LIMITS.CHANGED_IDS);
        expect(waitingOf(relay!)).toBe(0);
        await expect(pc.refused).resolves.toBe(503);
        finish(KEYS.one);
        await new Promise((r) => setTimeout(r, 30));
        expect(relay!.rooms.size().links).toBe(0);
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
        await until(() => mockKey.mock.calls.length === 2);
        relay!.stop();
        const down = closeServerConnections(server, chat, 5_000);
        await expect(Promise.all([pc.closed, phone.closed, late.refused])).resolves.toEqual([1001, 1001, 503]);
        await down;
    });

    it('확인이 끝나지 않아도 서버는 바로 내려간다', async () => {
        mockKey.mockImplementation(() => new Promise(() => undefined));
        const waiting = [dialPc(), dialPc('two')];
        await until(() => mockKey.mock.calls.length === 2);
        const from = Date.now();
        relay!.stop();
        await closeServerConnections(server, chat, 10_000);
        await expect(Promise.all(waiting.map((c) => c.refused))).resolves.toEqual([503, 503]);
        expect(Date.now() - from).toBeLessThan(LIMITS.CHECK_MS - 100);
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

    it('꺼져 있으면 채팅 소켓에 손대지 않고, 방도 타이머도 듣는 것도 없다', async () => {
        relay?.stop();
        await closeServerConnections(server, chat, 200);
        const untouched = new WebSocketServer({ noServer: true });
        expect(attachRemoteRelay(untouched, false)).toBeNull();
        expect(Object.hasOwn(untouched, 'handleUpgrade')).toBe(false);
        untouched.close();

        await start(false);
        expect(relay).toBeNull();
        for (const headers of [{ authorization: 'Bearer omk_live_one' }, { origin: mockOrigin }, {}]) {
            for (const path of [LIMITS.PATH, `${LIMITS.PATH}?a=1`]) {
                const client = dial(headers as Record<string, string>, path);
                await until(() => client.got.length === 1);
                expect(client.got).toEqual([`chat ${path}`]);
            }
        }
        expect(mockKey).not.toHaveBeenCalled();
        expect(getEventBus().listenerCount(API_KEY_CHANGED)).toBe(0);
    });
});
