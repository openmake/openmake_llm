/**
 * 중계가 정하는 접속 주소 — 진짜 http 서버에 앞단이 적는 머리말을 실어 보낸다. 감사 기록에 남는 주소를 REST 가 같은 요청에서 정한 것과 견준다.
 */
const mockAudit = jest.fn(async (_e: { ipAddress: string }) => undefined);
/** 키의 조회가 이것을 기다린다 */
let mockHold: Promise<void> | undefined;
jest.mock('../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getApiKeyByHash: async () => {
            await mockHold;
            return { id: 'k1', user_id: 'u1', scopes: ['chat'], is_active: true };
        },
        getUserById: async (id: string) => ({ id, role: 'user', is_active: true }),
        recordApiKeyUsage: async () => undefined,
        logAudit: (e: { ipAddress: string }) => mockAudit(e),
    }),
}));

import express from 'express';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { WebSocket, WebSocketServer } from 'ws';
import { generateApiKey } from '../../auth/api-key-utils';
import { closeServerConnections } from '../../boot/graceful-shutdown';
import { getConfig } from '../../config/env';
import { REMOTE_RELAY } from '../../config/remote-relay';
import { getRequestIP } from '../../middlewares/rate-limiters';
import { attachRemoteRelay, type RemoteRelay } from '../socket';

const SITE = 'app.example.com';
const KEY = { authorization: `Bearer ${generateApiKey()}` };
const PHONE = { origin: `https://${SITE}` };

let server: Server;
let chat: WebSocketServer;
let relay: RemoteRelay;
let port: number;
/** 곧바로 온 쪽의 주소를 이것으로 바꾼다. 없으면 이 컴퓨터다 */
let direct: string | null;

beforeEach(async () => {
    jest.replaceProperty(getConfig(), 'corsOrigins', `https://${SITE}`);
    jest.replaceProperty(getConfig(), 'trustedProxies', ['loopback']);
    mockAudit.mockClear();
    direct = null;
    const app = express();
    app.set('trust proxy', getConfig().trustedProxies);
    app.get('/ip', (req, res) => { res.send(getRequestIP(req)); });
    server = createServer(app);
    server.prependListener('connection', (socket) => {
        if (direct) Object.defineProperty(socket, 'remoteAddress', { value: direct });
    });
    chat = new WebSocketServer({ server });
    relay = attachRemoteRelay(chat, true)!;
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
    relay.stop();
    await closeServerConnections(server, chat, 200);
    jest.restoreAllMocks();
});

/** 붙으면 101, 아니면 거절한 번호 */
function dial(headers: Record<string, string>): Promise<number> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${REMOTE_RELAY.PATH}`, { headers: { host: SITE, ...headers } });
    return new Promise((r) => {
        ws.on('error', () => undefined);
        ws.on('open', () => { ws.terminate(); r(101); });
        ws.on('unexpected-response', (_q, res) => { ws.terminate(); r(res.statusCode ?? 0); });
    });
}

describe('접속 주소', () => {
    const CF = 'cf-connecting-ip';
    const XFF = 'x-forwarded-for';
    it.each<[string, string | null, Record<string, string>, string]>([
        ['앞단 둘을 거침', null, { [XFF]: '::1', [CF]: '203.0.113.7' }, '203.0.113.7'],
        ['앞단 둘을 거침, IPv6', null, { [XFF]: '127.0.0.1', [CF]: '2001:db8::7' }, '2001:db8::7'],
        ['앞단 하나를 거침', null, { [XFF]: '203.0.113.8' }, '203.0.113.8'],
        ['앞단 하나를 거치며 머리말을 꾸밈', null, { [XFF]: '198.51.100.1, 203.0.113.8', [CF]: '198.51.100.2' }, '203.0.113.8'],
        ['곧바로 옴', '203.0.113.9', {}, '203.0.113.9'],
        ['곧바로 오며 머리말을 꾸밈', '203.0.113.9', { [XFF]: '198.51.100.1', [CF]: '198.51.100.2', 'true-client-ip': '198.51.100.3' }, '203.0.113.9'],
        ['이 컴퓨터에서 옴', null, {}, '127.0.0.1'],
        ['주소가 아닌 글', null, { [XFF]: '::1', [CF]: 'nowhere' }, '::1'],
    ])('REST 와 같다: %s', async (_name, from, headers, address) => {
        direct = from;
        await expect(dial({ ...KEY, ...headers })).resolves.toBe(403);
        expect(mockAudit.mock.calls.map(([e]) => e.ipAddress)).toEqual([address]);
        const rest = await fetch(`http://127.0.0.1:${port}/ip`, { headers });
        await expect(rest.text()).resolves.toBe(address);
    });

    it('폰은 그 주소로 센다. IPv6 이웃은 한 칸이고 IPv4 이웃은 따로다', async () => {
        const from = (address: string) => dial({ ...PHONE, [XFF]: '::1', [CF]: address });
        for (const [full, same, other] of [
            ['2001:db8:1:2::1', '2001:db8:1:2:ffff::9', '2001:db8:1:3::1'],
            ['203.0.113.1', '203.0.113.1', '203.0.113.2'],
        ]) {
            for (let i = 0; i < REMOTE_RELAY.ADDRESS_JOINS; i++) await expect(from(full)).resolves.toBe(101);
            await expect(from(same)).resolves.toBe(429);
            await expect(from(other)).resolves.toBe(101);
        }
    });

    it('IPv6 는 /48 로도 센다', async () => {
        const from = (address: string) => dial({ ...PHONE, [XFF]: '::1', [CF]: address });
        for (let i = 0; i < REMOTE_RELAY.NETWORK_JOINS; i++) await expect(from(`2001:db8:1:${i.toString(16)}::1`)).resolves.toBe(101);
        await expect(from('2001:db8:1:ffff::1')).resolves.toBe(429);
        await expect(from('2001:db8:2:ffff::1')).resolves.toBe(101);
    });

    it('함께 도는 키 확인도 같은 칸으로 센다', async () => {
        const from = (address: string) => dial({ ...KEY, [XFF]: '::1', [CF]: address });
        let go = (): void => undefined;
        mockHold = new Promise((r) => { go = r; });
        const many = Array.from({ length: REMOTE_RELAY.CHECKS_PER_ADDRESS + 1 }, (_, i) => from(`2001:db8:1:2::${i + 1}`));
        await expect(Promise.race(many)).resolves.toBe(429);
        go();
        expect((await Promise.all(many)).sort()).toEqual([...Array<number>(REMOTE_RELAY.CHECKS_PER_ADDRESS).fill(403), 429]);
        expect(mockAudit.mock.calls.every(([e]) => /^2001:db8:1:2::\d$/.test(e.ipAddress))).toBe(true); // 기록에는 묶기 전의 것
        await expect(from('2001:db8:1:2::1')).resolves.toBe(403);
    });
});
