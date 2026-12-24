/**
 * API 키 소켓의 스코프(보안 점검 A1-5) — 실제 ws 서버·클라이언트로 실제 WebSocketHandler 를 돈다.
 * bridge 키 소켓으로 채팅 추론을 돌리거나, chat 키 소켓이 에이전트 작업 이벤트를 받던 갭.
 * 막은 것: 인증·Origin 판정·도구 목록·채팅 처리·브리지 처리·분석 집계·감사 저장.
 */
import { EventEmitter } from 'events';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClusterManager } from '../../cluster/manager';

let scopes: string[] | undefined;
jest.mock('../ws-auth', () => ({
    authenticateWebSocket: jest.fn(async () => ({
        userId: 'u1', userRole: 'user', authMethod: scopes ? 'bearer' : 'cookie', ...(scopes ? { apiKeyScopes: scopes, apiKeyId: 'key-1' } : {}),
    })),
    refreshWebSocketAuthentication: jest.fn(async () => ({ userId: null })),
}));
jest.mock('../../security/cors-policy', () => ({ isOriginAllowed: () => true }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ listTools: async () => [] }) }));
jest.mock('../ws-chat-handler', () => ({ handleChatMessage: jest.fn() }));
jest.mock('../ws-bridge-handler', () => ({ handleBridgeMessage: jest.fn(async () => undefined), closeExpiredBridge: jest.fn() }));
jest.mock('../../monitoring/analytics', () => ({
    getAnalyticsSystem: () => ({ startSession: jest.fn(), endSession: jest.fn(), incrementSessionQuery: jest.fn() }),
}));
const mockAudit = jest.fn(async (_e: unknown) => undefined);
jest.mock('../../security/security-audit', () => ({ auditSecurityEvent: (e: unknown) => mockAudit(e) }));

const { WebSocketHandler } = require('../handler') as typeof import('../handler');
const { WS_CONNECTION_ERROR_MESSAGES } = require('../ws-connection-locales') as typeof import('../ws-connection-locales');
const { handleChatMessage } = require('../ws-chat-handler') as { handleChatMessage: jest.Mock };
const { handleBridgeMessage } = require('../ws-bridge-handler') as { handleBridgeMessage: jest.Mock };

const DENIED = WS_CONNECTION_ERROR_MESSAGES.ko.apiKeyScopeDenied;
type Event = Record<string, unknown>;

describe('API 키 소켓의 스코프 (실제 소켓)', () => {
    let wss: WebSocketServer;
    let handler: InstanceType<typeof WebSocketHandler>;
    const clients: WebSocket[] = [];

    beforeEach(async () => {
        jest.clearAllMocks();
        wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
        await new Promise<void>((r) => wss.once('listening', r));
        const cluster = Object.assign(new EventEmitter(), { clusterName: 'test', getStats: () => ({}), getNodes: () => [] }) as unknown as ClusterManager;
        handler = new WebSocketHandler(wss, cluster);
    });
    afterEach(async () => {
        handler.stopHeartbeat();
        for (const c of clients) c.terminate();
        clients.length = 0;
        await new Promise<void>((r) => wss.close(() => r()));
    });

    async function until(cond: () => boolean): Promise<void> {
        for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
        expect(cond()).toBe(true);
    }
    /** 연결하고 초기 전송이 끝날 때(build_id)까지 기다린다 */
    async function open(keyScopes?: string[]) {
        scopes = keyScopes;
        const client = new WebSocket(`ws://127.0.0.1:${(wss.address() as { port: number }).port}/`);
        clients.push(client);
        const received: Event[] = [];
        client.on('message', (d) => received.push(JSON.parse(d.toString())));
        await until(() => received.some((e) => e.type === 'build_id'));
        return {
            client, received,
            send: (msg: Event) => client.send(JSON.stringify(msg)),
            errors: () => received.filter((e) => e.type === 'error').map((e) => e.message),
        };
    }

    test('bridge 키로는 채팅하지 못한다 — 이유를 알리고 감사에 남기며, 연결과 브리지는 그대로다', async () => {
        const c = await open(['bridge']);
        c.send({ type: 'chat', message: 'hi' });
        await until(() => c.errors().length === 1);
        expect(c.errors()).toEqual([DENIED]);
        expect(handleChatMessage).not.toHaveBeenCalled();
        expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'security.authz_denied', userId: 'u1', resourceId: 'ws chat', details: { reason: 'api_key_scope', scope: 'chat', apiKeyId: 'key-1' },
        }));
        c.send({ type: 'bridge_hello', deviceId: 'd1' });
        await until(() => handleBridgeMessage.mock.calls.length === 1);
        expect(c.client.readyState).toBe(WebSocket.OPEN);
    });

    test.each([['chat 키', ['chat']], ['전체 권한 키', ['*']], ['쿠키 로그인', undefined]])('%s 는 채팅한다', async (_name, keyScopes) => {
        const c = await open(keyScopes);
        c.send({ type: 'chat', message: 'hi' });
        await until(() => handleChatMessage.mock.calls.length === 1);
        expect(c.errors()).toEqual([]);
    });

    test('작업 진행 이벤트는 작업을 볼 수 있는 연결에만 간다(이어받기 요청도 같다)', async () => {
        const chat = await open(['chat']);
        const bridge = await open(['bridge']);
        const web = await open();
        handler.sendToUser('u1', { type: 'agent_task_progress', taskId: 't1' });
        await until(() => [bridge, web].every((c) => c.received.some((e) => e.type === 'agent_task_progress')));
        chat.send({ type: 'agent_task_resume', afterSeq: 0 });
        await until(() => chat.errors().length === 1);
        expect(chat.received.some((e) => e.type === 'agent_task_progress')).toBe(false);
    });

    test('스코프가 빈 키는 채팅하지 못하고 작업 이벤트도 받지 못한다', async () => {
        const empty = await open([]);
        const web = await open();
        handler.sendToUser('u1', { type: 'agent_task_progress', taskId: 't1' });
        await until(() => web.received.some((e) => e.type === 'agent_task_progress'));
        empty.send({ type: 'chat', message: 'hi' });
        await until(() => empty.errors().length === 1);
        expect(empty.errors()).toEqual([DENIED]);
        expect(handleChatMessage).not.toHaveBeenCalled();
        expect(empty.received.some((e) => e.type === 'agent_task_progress')).toBe(false);
    });

    test('모르는 종류의 메시지는 종전처럼 조용히 버린다', async () => {
        const c = await open(['bridge']);
        c.send({ type: 'bridge_future' });
        c.send({ type: 'chat', message: 'hi' });
        await until(() => c.errors().length > 0);
        expect(c.errors()).toEqual([DENIED]);
        expect(mockAudit).toHaveBeenCalledTimes(1);
    });
});
