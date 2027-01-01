/**
 * 중계를 켜도 채팅이 그대로인가 — 실제 채팅 처리기(WebSocketHandler)와 실제 인증 함수를 진짜 http·ws 서버에서 켠 채와 끈 채로 돌려 견준다.
 * 막은 것: DB, 로그인 토큰의 서명 확인, 도구 목록, 답 만들기, 집계, 감사 저장.
 */
jest.mock('../../auth', () => ({
    verifyToken: async (t: string) => (t === 'good' ? { userId: 'u1', iat: 1_000, exp: Math.floor(Date.now() / 1000) + 600 } : null),
}));
jest.mock('../../data/user-manager', () => ({
    isAdminRole: () => false,
    getUserManager: () => ({ getUserById: async (id: string) => ({ id, role: 'user', is_active: true }) }),
}));
jest.mock('../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getApiKeyByHash: async (hash: string) => (['chat', 'bridge'].includes(hash) ? { id: hash, user_id: 'u2', scopes: [hash], is_active: true } : undefined),
        getUserById: async (id: string) => ({ id, role: 'user', is_active: true }),
        recordApiKeyUsage: async () => undefined,
    }),
}));
jest.mock('../../auth/api-key-utils', () => ({
    API_KEY_PREFIX: 'omk_live_', isValidApiKeyFormat: () => true, hashApiKey: (k: string) => k.replace('omk_live_', ''),
}));
jest.mock('../../security/cors-policy', () => ({ isOriginAllowed: (o?: string) => o === 'https://app.example.com' }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ listTools: async () => [] }) }));
jest.mock('../../sockets/ws-chat-handler', () => ({ handleChatMessage: jest.fn() }));
jest.mock('../../monitoring/analytics', () => ({
    getAnalyticsSystem: () => ({ startSession: jest.fn(), endSession: jest.fn(), incrementSessionQuery: jest.fn() }),
}));
jest.mock('../../security/security-audit', () => ({ auditSecurityEvent: async () => undefined }));

import { EventEmitter } from 'events';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { WebSocket, WebSocketServer } from 'ws';
import { closeServerConnections } from '../../boot/graceful-shutdown';
import type { ClusterManager } from '../../cluster/manager';
import { REMOTE_RELAY } from '../../config/remote-relay';
import { WebSocketHandler } from '../../sockets/handler';
import { handleChatMessage } from '../../sockets/ws-chat-handler';
import { attachRemoteRelay, type RemoteRelay } from '../socket';

const mockChat = handleChatMessage as unknown as jest.Mock;
const ORIGIN = { origin: 'https://app.example.com' };

/** server.ts 와 같은 차례로 세우고 내린다 */
async function serve(enabled: boolean) {
    const server: Server = createServer();
    const wss = new WebSocketServer({ server });
    const relay: RemoteRelay | null = attachRemoteRelay(wss, enabled);
    const cluster = Object.assign(new EventEmitter(), { clusterName: 'test', getStats: () => ({}), getNodes: () => [] });
    const handler = new WebSocketHandler(wss, cluster as unknown as ClusterManager);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const dial = (headers: Record<string, string>, path = '/') => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
        const types: string[] = [];
        ws.on('error', () => undefined);
        ws.on('message', (d) => types.push((JSON.parse(d.toString()) as { type: string }).type));
        const closed = new Promise<[number, string]>((r) => ws.on('close', (code, why) => r([code, why.toString()])));
        return { ws, types, closed };
    };
    const stop = async () => {
        relay?.stop();
        handler.stopHeartbeat();
        await closeServerConnections(server, wss, 5_000);
    };
    return { wss, dial, stop };
}
async function until(cond: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(cond()).toBe(true);
}

/** 붙는 꼴마다: 받은 것의 차례, 채팅 처리기가 본 사용자, 내려갈 때의 닫힘 */
async function run(enabled: boolean) {
    const { wss, dial, stop } = await serve(enabled);
    const seen: Record<string, unknown> = {};
    const callers: [string, Record<string, string>, string][] = [
        ['쿠키', { ...ORIGIN, cookie: 'auth_token=good' }, '/'],
        ['쿠키와 말 고르기', { ...ORIGIN, cookie: 'a=1; auth_token=good' }, '/?lang=en'],
        ['토큰', { ...ORIGIN, authorization: 'Bearer good' }, '/'],
        ['쿠키와 키', { ...ORIGIN, cookie: 'auth_token=good', authorization: 'Bearer omk_live_chat' }, '/'],
        ['키', { authorization: 'Bearer omk_live_chat' }, '/'],
        ['손님', ORIGIN, '/'],
        ['틀린 쿠키', { ...ORIGIN, cookie: 'auth_token=bad' }, '/'],
    ];
    const open = [];
    for (const [name, headers, path] of callers) {
        mockChat.mockClear();
        const c = dial(headers, path);
        await until(() => c.types.includes('build_id'));
        c.ws.send(JSON.stringify({ type: 'chat', message: '안녕' }));
        await until(() => mockChat.mock.calls.length === 1);
        const { extWs } = mockChat.mock.calls[0][2] as { extWs: { _authenticatedUserId: string | null; _authenticatedUserRole: string } };
        seen[name] = [c.types, extWs._authenticatedUserId, extWs._authenticatedUserRole];
        open.push(c);
    }
    const stranger = dial({ origin: 'https://other.example.com' });
    seen['모르는 출처'] = [(await stranger.closed)[0], stranger.types];
    await until(() => wss.clients.size === callers.length);

    const from = Date.now();
    const closed = Promise.all(open.map((c) => c.closed));
    await stop();
    seen['내려감'] = await closed;
    expect(Date.now() - from).toBeLessThan(2_000);
    return seen;
}

it('켜도 채팅의 인증, 받는 것, 내려갈 때의 닫힘이 꺼졌을 때와 같다', async () => {
    const off = await run(false);
    expect(off).toMatchObject({ 쿠키: [expect.anything(), 'u1', 'user'], 토큰: [expect.anything(), 'u1', 'user'], 키: [expect.anything(), 'u2', 'user'], 손님: [expect.anything(), null, 'guest'] });
    expect(off['내려감']).toEqual(Array.from({ length: 7 }, () => [1001, 'server_shutdown']));
    await expect(run(true)).resolves.toEqual(off);
});

it('채팅과 중계가 함께 붙은 채 내려가면 모두 바로 닫힌다', async () => {
    const { wss, dial, stop } = await serve(true);
    const chats = [dial({ ...ORIGIN, cookie: 'auth_token=good' }), dial({ authorization: 'Bearer omk_live_bridge' })];
    await until(() => chats.every((c) => c.types.includes('build_id')));
    const join = Buffer.concat([Buffer.from([1, 0x80, 0, 0, 0, 16]), Buffer.alloc(16, 7)]);
    const seat = async (headers: Record<string, string>) => {
        const c = dial(headers, REMOTE_RELAY.PATH);
        c.ws.removeAllListeners('message');
        const got: string[] = [];
        c.ws.on('message', (d: Buffer) => got.push(d.toString('hex')));
        await new Promise<void>((r) => c.ws.on('open', () => r()));
        c.ws.send(join);
        return { ...c, got };
    };
    const pc = await seat({ authorization: 'Bearer omk_live_bridge' });
    await new Promise((r) => setTimeout(r, 30));
    const phone = await seat({ ...ORIGIN, host: 'app.example.com' });
    await until(() => pc.got.length === 1 && phone.got.length === 1);
    expect(wss.clients.size).toBe(2); // 중계의 것은 채팅의 것으로 세지 않는다

    const from = Date.now();
    const closed = Promise.all([...chats, pc, phone].map(async (c) => (await c.closed)[0]));
    await stop();
    await expect(closed).resolves.toEqual([1001, 1001, 1001, 1001]);
    expect(Date.now() - from).toBeLessThan(2_000);
});

it('켜져 있을 때만 중계의 경로가 채팅 처리기에 닿지 않는다', async () => {
    for (const enabled of [false, true]) {
        const { wss, dial, stop } = await serve(enabled);
        const c = dial({ ...ORIGIN, cookie: 'auth_token=good' }, REMOTE_RELAY.PATH);
        if (enabled) await c.closed; // 이 서버의 출처가 아니라 거절된다
        else await until(() => c.types.includes('build_id'));
        await until(() => wss.clients.size === (enabled ? 0 : 1));
        expect(c.types.length > 0).toBe(!enabled);
        await stop();
    }
});
