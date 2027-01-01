/**
 * 중계의 경로가 남기는 기록의 전부 — 로그와 감사를 모두 모아 글자까지 견준다.
 * 키의 꼴과 해시, 출처의 허락 목록은 진짜를 쓴다. 막은 것은 DB 와 기록을 받는 곳뿐이다.
 */
import { createHash } from 'crypto';

const mockLines: unknown[][] = [];
jest.mock('../../utils/logger', () => {
    const at = (level: string, category: string) => (...args: unknown[]) => { mockLines.push([level, category, ...args]); };
    return {
        createLogger: (category: string) => ({ debug: at('debug', category), info: at('info', category), warn: at('warn', category), error: at('error', category) }),
    };
});
const mockAudit = jest.fn(async (_e: unknown): Promise<void> => undefined);
const mockKeys = new Map<string, object>();
let mockDown: Error | null = null;
let mockUsage: Error | null = null;
jest.mock('../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getApiKeyByHash: async (hash: string) => { if (mockDown) throw mockDown; return mockKeys.get(hash); },
        getUserById: async (id: string) => ({ id, role: 'user', is_active: true }),
        recordApiKeyUsage: async () => { if (mockUsage) throw mockUsage; },
        logAudit: (e: unknown) => mockAudit(e),
    }),
}));

import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { WebSocket, WebSocketServer } from 'ws';
import { generateApiKey, hashApiKey } from '../../auth/api-key-utils';
import { closeServerConnections } from '../../boot/graceful-shutdown';
import { getConfig } from '../../config/env';
import { REMOTE_RELAY } from '../../config/remote-relay';
import { auditSecurityEvent } from '../../security/security-audit';
import { attachRemoteRelay } from '../socket';

const ROOM = Buffer.from('5ec2e7005ec2e7005ec2e7005ec2e700', 'hex');
const SEALED = Buffer.concat([Buffer.from([1, 0x10, 0, 0, 0, 40]), Buffer.alloc(40, 0xa7)]);
const JOIN = Buffer.concat([Buffer.from([1, 0x80, 0, 0, 0, 16]), ROOM]);
const HOST = 'app.example.com';

it('사용자, 방의 해시 앞 8자, 크기의 합, 때, 오류의 종류만 남는다', async () => {
    jest.replaceProperty(getConfig(), 'corsOrigins', `https://${HOST},http://${HOST}`);
    const keyOf = (id: string, scopes: string[], more: object = {}): string => {
        const key = generateApiKey();
        mockKeys.set(hashApiKey(key), { id, user_id: 'u1', scopes, is_active: true, ...more });
        return key;
    };
    const good = keyOf('k1', ['bridge']);
    const chatOnly = keyOf('k2', ['chat']);
    const old = keyOf('k3', ['bridge'], { expires_at: new Date(Date.now() - 1_000).toISOString() });
    const unknown = generateApiKey();

    const server = createServer();
    const chat = new WebSocketServer({ server });
    const relay = attachRemoteRelay(chat, true)!;
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    mockLines.length = 0;
    const dial = (headers: Record<string, string>) => {
        const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}${REMOTE_RELAY.PATH}`, { headers: { host: HOST, ...headers } });
        ws.on('error', () => undefined);
        const got: Buffer[] = [];
        ws.on('message', (d: Buffer) => got.push(d));
        return {
            ws, got,
            open: new Promise<void>((r) => ws.on('open', () => r())),
            closed: new Promise<number>((r) => ws.on('close', (code) => r(code))),
            refused: new Promise<number>((r) => ws.on('unexpected-response', (_q, res) => { r(res.statusCode ?? 0); ws.terminate(); })),
        };
    };
    const byKey = (key: string) => dial({ authorization: `Bearer ${key}` });

    // 거절되는 것들. 오류에는 비밀이 들어 있다고 한다
    await expect(byKey('omk_live_short').refused).resolves.toBe(401);
    await expect(byKey(unknown).refused).resolves.toBe(401);
    await expect(byKey(old).refused).resolves.toBe(401);
    await expect(byKey(chatOnly).refused).resolves.toBe(403);
    mockAudit.mockRejectedValueOnce(Object.assign(new SyntaxError(`저장 실패 ${chatOnly}`), { detail: chatOnly, room: ROOM }));
    await expect(byKey(chatOnly).refused).resolves.toBe(403);
    await expect(dial({ origin: `http://${HOST}` }).refused).resolves.toBe(403);
    await expect(dial({ origin: 'https://other.example.com' }).refused).resolves.toBe(403);
    mockDown = Object.assign(new TypeError(`조회 실패 ${good}`), { detail: good, room: ROOM });
    await expect(byKey(good).refused).resolves.toBe(401);
    mockDown = null;
    mockUsage = new RangeError(`기록 실패 ${good}`);

    // 맺고 나르고 떠난다
    const pc = byKey(good);
    await pc.open;
    pc.ws.send(JOIN);
    await new Promise((r) => setTimeout(r, 30));
    const phone = dial({ origin: `https://${HOST}`, cookie: 'auth_token=mine' });
    await phone.open;
    phone.ws.send(JOIN);
    phone.ws.send(SEALED);
    for (let i = 0; i < 200 && pc.got.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(pc.got[1].equals(SEALED)).toBe(true);
    pc.ws.close();
    await expect(phone.closed).resolves.toBe(4404);
    relay.stop();
    await closeServerConnections(server, chat, 200);

    const room = createHash('sha256').update(ROOM).digest('hex').slice(0, 8);
    const lines = mockLines.map((l) => l.map((x) => (typeof x === 'string' ? x.replace(/\d+(초|ms)/g, '#$1') : x)));
    expect(lines).toEqual([
        ['warn', 'RemoteRelay', '[WS] 만료된 API key 연결 시도 차단'],
        ['info', 'RemoteRelay', '[WS] API key 인증 연결: userId=u1'],
        ['info', 'RemoteRelay', '[WS] API key 인증 연결: userId=u1'],
        ['warn', 'RemoteRelay', '감사 기록 실패: SyntaxError'],
        ['warn', 'RemoteRelay', '[WS] API key 인증 실패: TypeError'],
        ['info', 'RemoteRelay', '[WS] API key 인증 연결: userId=u1'],
        ['warn', 'RemoteRelay', '[WS] API key 사용 기록 실패: RangeError'],
        ['info', 'RemoteRelay', `방 열림: userId=u1, room=${room}`],
        ['info', 'RemoteRelay', expect.stringContaining(`방 닫힘: userId=u1, room=${room}, `)],
    ]);
    const denied = {
        action: 'security.authz_denied', userId: 'u1', resourceType: 'websocket', resourceId: 'ws remote_relay',
        details: { reason: 'api_key_scope', scope: 'bridge', apiKeyId: 'k2' }, ipAddress: '127.0.0.1',
    } as const;
    const row = { ...denied, details: { ...denied.details, actorId: 'u1' } };
    expect(mockAudit.mock.calls).toEqual([[row], [row]]);

    // 방의 값, 묶음, 키는 어떤 꼴로도 없다
    const all = JSON.stringify([mockLines, mockAudit.mock.calls]);
    for (const secret of [ROOM, SEALED.subarray(6)]) {
        for (const as of ['hex', 'base64', 'base64url'] as const) expect(all).not.toContain(secret.toString(as).slice(0, 16));
    }
    for (const key of [good, chatOnly, old, unknown]) {
        expect(all).not.toContain(key.slice(9, 21));
        expect(all).not.toContain(hashApiKey(key).slice(0, 12));
    }

    // 다른 경로가 쓰는 공용 함수가 같은 일로 남기는 행과 같다
    await auditSecurityEvent(denied);
    expect(mockAudit.mock.calls[2]).toEqual([row]);
});
