/**
 * 답을 만드는 동안 접속 토큰이 만료되면 — 답이 끝날 때까지 같은 연결을 닫지 않고, 그동안 새 일은 받지 않는다. 끝나면 만료로 닫는다.
 * 실제 ws 서버·클라이언트로 실제 WebSocketHandler 와 이어받기 레지스트리를 돈다. 막은 것: 인증·Origin 판정·도구 목록·채팅 처리·분석 집계.
 */
process.env.WS_STREAM_DETACH_GRACE_MS = '400';

import { EventEmitter } from 'events';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClusterManager } from '../../cluster/manager';
import { AGENT_TASK_PROGRESS, emitUserAuthRevoked, getEventBus } from '../../utils/event-bus';

type AuthResult = { userId: string | null; userRole: string; authMethod?: string; tokenExpiresAtMs?: number };
let authResult: AuthResult = { userId: 'u-exp', userRole: 'user', authMethod: 'cookie' };
let refreshResult: AuthResult = { userId: null, userRole: 'guest' };
jest.mock('../ws-auth', () => ({
    authenticateWebSocket: jest.fn(async () => authResult),
    refreshWebSocketAuthentication: jest.fn(async () => refreshResult),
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
    let cluster: EventEmitter & ClusterManager;
    let port: number;
    const clients: WebSocket[] = [];

    beforeEach(async () => {
        handleChatMessage.mockReset();
        wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
        await new Promise<void>((r) => wss.once('listening', r));
        port = (wss.address() as { port: number }).port;
        cluster = Object.assign(new EventEmitter(), {
            clusterName: 'test', getStats: () => ({}), getNodes: () => [],
        }) as unknown as EventEmitter & ClusterManager;
        handler = new WebSocketHandler(wss, cluster);
    });
    afterEach(async () => {
        handler.stopHeartbeat();
        for (const c of clients) c.terminate();
        clients.length = 0;
        await new Promise<void>((r) => wss.close(() => r()));
    });


    const expiresIn = (ms?: number, userRole = 'user'): void => { authResult = { userId: 'u-exp', userRole, authMethod: 'cookie', ...(ms !== undefined && { tokenExpiresAtMs: Date.now() + ms }) }; };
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
            ws._abortController = abort;
            entry = registry.open(resolveStreamKey(ws)!, ws, abort);
            registry.send(entry, { type: 'token', token: '앞부분' });
        });
        return { signal: abort.signal, say: (event) => registry.send(entry!, event), finish: () => registry.close(entry!) };
    }
    const errors = (received: Event[]): unknown[] => received.filter((m) => m.type === 'error').map((m) => m.message);

    /** 답을 만드는 중에 토큰이 만료된 연결 */
    async function expiredWhileGenerating(userRole?: string) {
        const turn = generating();
        expiresIn(150, userRole);
        const c = await open();
        c.client.send(JSON.stringify({ type: 'chat', message: 'q' }));
        await until(() => c.received.some((m) => m.type === 'token'));
        await wait(160);
        return { turn, ...c };
    }
    const send = async (c: { client: WebSocket }, message: Event): Promise<void> => { c.client.send(JSON.stringify(message)); await wait(40); };

    it('메시지와 심박이 와도 닫지 않고 답을 끝까지 같은 연결로 보낸다', async () => {
        const c = await expiredWhileGenerating();
        await send(c, { type: 'ping' });
        beat();
        c.turn.say({ type: 'token', token: '뒷부분' });
        await until(() => c.received.some((m) => m.token === '뒷부분'));
        expect([c.closed(), errors(c.received), c.turn.signal.aborted]).toEqual([null, [], false]);
        expect(c.received.some((m) => m.type === 'pong')).toBe(true);
        c.turn.finish();
    });

    it.each([['chat', [M.ko.tokenExpired]], ['resume', [M.ko.tokenExpired]], ['request_agents', []], ['agent_task_resume', []]])(
        '그동안 온 %s 는 받지 않는다 — 연결과 만들던 답은 그대로다', async (type, told) => {
            const c = await expiredWhileGenerating();
            const before = c.received.length;
            await send(c, { type, message: '새 질문' });
            expect(c.received.slice(before).map((m) => m.message)).toEqual(told);
            expect([handleChatMessage.mock.calls.length, c.closed(), c.turn.signal.aborted]).toEqual([1, null, false]);
            c.turn.say({ type: 'token', token: '뒷부분' });
            await until(() => c.received.some((m) => m.token === '뒷부분'));
            c.turn.finish();
        });

    describe('그동안 온 토큰 갱신은', () => {
        const fresh = (userId: string | null): void => { refreshResult = { userId, userRole: 'user', tokenExpiresAtMs: Date.now() + 60_000 }; };
        const after = async (message: Event) => {
            const c = await expiredWhileGenerating('admin');
            const before = c.received.length;
            const stats = jest.spyOn(cluster, 'getStats');
            await send(c, { type: 'refresh', ...message });
            return { c, stats, got: c.received.slice(before).map((m) => (m.type === 'update' ? 'update' : m.message)) };
        };

        it('같은 계정의 새 토큰이면 상태를 보내고 새 질문을 받는다', async () => {
            fresh('u-exp');
            const { c, got } = await after({ authToken: 'new' });
            expect([got, c.closed(), c.turn.signal.aborted]).toEqual([['update'], null, false]);
            await send(c, { type: 'chat', message: '새 질문' });
            expect(handleChatMessage).toHaveBeenCalledTimes(2);
        });

        it('새 토큰이 없으면 만료로 거절한다 — 연결과 만들던 답은 그대로다', async () => {
            const { c, got } = await after({});
            expect([got, c.closed(), c.turn.signal.aborted]).toEqual([[M.ko.tokenExpired], null, false]);
        });

        it.each([['확인되지 않는 토큰', null, 'authRefreshFailed', 'refresh_auth_failed'], ['다른 계정의 토큰', 'u-other', 'refreshUserMismatch', 'user_mismatch']] as const)(
            '%s이면 닫고 상태를 보내지 않는다', async (_name, userId, message, reason) => {
                fresh(userId);
                const { c, stats, got } = await after({ authToken: 'new' });
                await until(() => c.closed() !== null);
                expect(stats).not.toHaveBeenCalled(); // 닫는 연결에는 글이 나가지 않는다 — 상태를 만들지도 않는다
                expect([got, c.closed(), c.reason()]).toEqual([[M.ko[message]], 1008, reason]);
            });
    });

    it('그동안 다른 작업의 진행과 관리자 알림, 전체 알림은 가지 않는다', async () => {
        const notify = async (c: { received: Event[] }): Promise<unknown[]> => {
            const before = c.received.length;
            getEventBus().emit(AGENT_TASK_PROGRESS, { userId: 'u-exp', taskId: 't', status: 'running', progress: 1, currentTurn: 1 });
            cluster.emit('event', { type: 'node:online' });
            handler.broadcast({ type: 'notice' });
            await wait(40);
            return c.received.slice(before).map((m) => m.type);
        };
        const c = await expiredWhileGenerating('admin');
        expect(await notify(c)).toEqual([]);
        expiresIn(undefined, 'admin');
        expect(await notify(await open())).toHaveLength(3);
        c.turn.say({ type: 'token', token: '뒷부분' });
        await until(() => c.received.some((m) => m.token === '뒷부분'));
        c.turn.finish();
    });

    it('그동안에도 만들던 답은 멈출 수 있다', async () => {
        const c = await expiredWhileGenerating();
        await send(c, { type: 'abort' });
        expect(c.turn.signal.aborted).toBe(true);
    });

    it.each([['다음 메시지', (c: { client: WebSocket }) => send(c, { type: 'ping' }), 1008, [M.ko.tokenExpired]], ['다음 심박', async () => beat(), 1006, []]] as const)(
        '답이 끝나면 %s에서 만료로 닫는다', async (_name, next, code, told) => {
            const c = await expiredWhileGenerating();
            c.turn.finish();
            await next(c);
            await until(() => c.closed() !== null);
            expect([c.closed(), errors(c.received)]).toEqual([code, told]);
        });

    it('계정이 막히면 미루던 연결도 바로 끊고 만들던 답을 멈춘다', async () => {
        const c = await expiredWhileGenerating();
        emitUserAuthRevoked({ userId: 'u-exp', reason: 'account_disabled' });
        await until(() => c.closed() !== null);
        expect([c.closed(), c.reason(), c.turn.signal.aborted]).toEqual([1008, 'auth_revoked', true]);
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
