/**
 * 답을 만드는 동안 접속 토큰이 만료되면 — 답의 실패로 읽힐 안내 없이 닫고, 새 토큰으로 다시 붙은 화면이 그 답을 이어받는다.
 * 실제 ws 서버·클라이언트로 실제 WebSocketHandler 와 이어받기 레지스트리를 돈다. 막은 것: 인증·Origin 판정·도구 목록·채팅 처리·분석 집계.
 */
process.env.WS_STREAM_DETACH_GRACE_MS = '400';

import { EventEmitter } from 'events';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClusterManager } from '../../cluster/manager';

type AuthResult = { userId: string | null; userRole: string; authMethod?: string; tokenExpiresAtMs?: number };
let authResult: AuthResult = { userId: 'u-exp', userRole: 'user', authMethod: 'cookie' };
jest.mock('../ws-auth', () => ({
    authenticateWebSocket: jest.fn(async () => authResult),
    refreshWebSocketAuthentication: jest.fn(async () => ({ userId: null })),
}));
jest.mock('../../security/cors-policy', () => ({ isOriginAllowed: () => true }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ listTools: async () => [] }) }));
jest.mock('../ws-chat-handler', () => ({ handleChatMessage: jest.fn() }));
jest.mock('../../monitoring/analytics', () => ({
    getAnalyticsSystem: () => ({ startSession: jest.fn(), endSession: jest.fn(), incrementSessionQuery: jest.fn() }),
}));

const { WebSocketHandler } = require('../handler') as typeof import('../handler');
const { getInFlightStreamRegistry, resolveStreamKey } = require('../ws-stream-registry') as typeof import('../ws-stream-registry');
const { WS_CONNECTION_ERROR_MESSAGES: M } = require('../ws-connection-locales') as typeof import('../ws-connection-locales');
const { handleChatMessage } = require('../ws-chat-handler') as { handleChatMessage: jest.Mock };

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
type Event = Record<string, unknown>;

// 심박 한 번을 시험이 돌린다
const beats: Array<() => void> = [];
const realSetInterval = global.setInterval;
beforeAll(() => {
    jest.spyOn(global, 'setInterval').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
        if (ms === 30_000) beats.push(fn);
        return realSetInterval(fn, ms, ...rest);
    }) as typeof setInterval);
});
const beat = (): void => beats.at(-1)!();

describe('접속 토큰 만료 (실제 소켓)', () => {
    let wss: WebSocketServer;
    let handler: InstanceType<typeof WebSocketHandler>;
    let port: number;
    const clients: WebSocket[] = [];

    beforeEach(async () => {
        handleChatMessage.mockReset();
        wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
        await new Promise<void>((r) => wss.once('listening', r));
        port = (wss.address() as { port: number }).port;
        const cluster = Object.assign(new EventEmitter(), {
            clusterName: 'test', getStats: () => ({}), getNodes: () => [],
        }) as unknown as ClusterManager;
        handler = new WebSocketHandler(wss, cluster);
    });
    afterEach(async () => {
        handler.stopHeartbeat();
        for (const c of clients) c.terminate();
        clients.length = 0;
        await new Promise<void>((r) => wss.close(() => r()));
    });


    const expiresIn = (ms?: number): void => { authResult = { userId: 'u-exp', userRole: 'user', authMethod: 'cookie', ...(ms !== undefined && { tokenExpiresAtMs: Date.now() + ms }) }; };
    async function open(): Promise<{ client: WebSocket; received: Event[]; closed: () => number | null; reason: () => string }> {
        const client = new WebSocket(`ws://127.0.0.1:${port}/`);
        clients.push(client);
        const received: Event[] = [];
        let code: number | null = null;
        let reason = '';
        client.on('message', (d) => received.push(JSON.parse(d.toString()) as Event));
        client.once('close', (c, r) => { code = c; reason = r.toString(); });
        await until(() => received.some((m) => m.type === 'build_id'));
        return { client, received, closed: () => code, reason: () => reason };
    }
    async function until(cond: () => boolean): Promise<void> {
        for (let i = 0; i < 200 && !cond(); i++) await wait(10);
        expect(cond()).toBe(true);
    }
    /** 채팅 처리를 대신한다 — 스트림을 열고 첫 글을 보낸 뒤 시험이 끝낼 때까지 만들고 있다 */
    function generating(): { signal: AbortSignal; say: (event: Event) => void; finish: () => void } {
        const abort = new AbortController();
        const registry = getInFlightStreamRegistry();
        let entry: ReturnType<typeof registry.open> | undefined;
        handleChatMessage.mockImplementation(async (ws: Parameters<typeof resolveStreamKey>[0]) => {
            entry = registry.open(resolveStreamKey(ws)!, ws, abort);
            registry.send(entry, { type: 'token', token: '앞부분' });
        });
        return { signal: abort.signal, say: (event) => registry.send(entry!, event), finish: () => registry.close(entry!) };
    }
    const errors = (received: Event[]): unknown[] => received.filter((m) => m.type === 'error').map((m) => m.message);

    it('만드는 중이면 안내 없이 1008 로 닫고, 다시 붙은 소켓이 앞부분과 나머지를 받는다', async () => {
        const turn = generating();
        expiresIn(250);
        const first = await open();
        first.client.send(JSON.stringify({ type: 'chat', message: 'q' }));
        await until(() => first.received.some((m) => m.type === 'token'));
        await wait(260);
        first.client.send(JSON.stringify({ type: 'ping' }));
        await until(() => first.closed() !== null);
        expect(first.closed()).toBe(1008);
        expect(errors(first.received)).toEqual([]);

        expiresIn(60_000);
        const second = await open();
        second.client.send(JSON.stringify({ type: 'resume' }));
        await until(() => second.received.some((m) => m.type === 'stream_resume'));
        expect(second.received.find((m) => m.type === 'stream_resume')).toMatchObject({ content: '앞부분' });
        turn.say({ type: 'token', token: '뒷부분' });
        await until(() => second.received.some((m) => m.token === '뒷부분'));
        await wait(450); // 이어받았으므로 유예가 지나도 끊기지 않는다
        expect(turn.signal.aborted).toBe(false);
        turn.finish();
    });

    it('메시지를 보내지 않는 연결도 심박이 만료 전에 알리고, 만료되면 같은 길로 닫는다', async () => {
        const turn = generating();
        expiresIn(400);
        const c = await open();
        c.client.send(JSON.stringify({ type: 'chat', message: 'q' }));
        await until(() => c.received.some((m) => m.type === 'token'));
        c.received.length = 0;
        (handler as unknown as { clients: Set<{ _lastExpiryWarningAtMs?: number }> }).clients.forEach((w) => { w._lastExpiryWarningAtMs = 0; });
        beat();
        await until(() => c.received.some((m) => m.type === 'token_warning'));
        await wait(400);
        beat();
        await until(() => c.closed() !== null);
        expect([c.closed(), c.reason(), errors(c.received), turn.signal.aborted]).toEqual([1008, 'token_expired', [], false]);
        turn.finish();
    });

    it('아무도 이어받지 않으면 유예 뒤에 모델 요청을 취소한다', async () => {
        const turn = generating();
        expiresIn(200);
        const c = await open();
        c.client.send(JSON.stringify({ type: 'chat', message: 'q' }));
        await until(() => c.received.some((m) => m.type === 'token'));
        await wait(210);
        c.client.send(JSON.stringify({ type: 'ping' }));
        await until(() => c.closed() !== null);
        expect(turn.signal.aborted).toBe(false);
        await until(() => turn.signal.aborted);
        expect(getInFlightStreamRegistry().size).toBe(0);
    });

    it('만드는 답이 없으면 만료를 알리고 닫는다', async () => {
        expiresIn(100);
        const c = await open();
        await wait(110);
        c.client.send(JSON.stringify({ type: 'ping' }));
        await until(() => c.closed() !== null);
        expect([c.closed(), errors(c.received)]).toEqual([1008, [M.ko.tokenExpired]]);
    });
});
