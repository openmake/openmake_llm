/**
 * 서버가 꺼지는 동안 — 만들던 답이 저장되기를 기다리는 사이에 새 연결·새 질문·이어받기를 받지 않고, 준비 중이던 질문도 시작하지 않으며, 계정 폐기는 계속 처리한다.
 * 실제 ws 서버·클라이언트로 실제 WebSocketHandler·채팅 핸들러·이어받기 레지스트리를 돈다. 막은 것: 인증, 채팅 파이프라인(processChat), DB 경계.
 */
import { EventEmitter } from 'events';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClusterManager } from '../../cluster/manager';

const processChat = jest.fn();
jest.mock('../../chat/request-handler', () => ({
    ChatRequestError: class ChatRequestError extends Error {},
    ChatRequestHandler: {
        resolveUserContextFromWebSocket: () => ({ userId: 'u1', userRole: 'user', userTier: 'free' }),
        processChat: (p: unknown) => processChat(p),
    },
}));
jest.mock('../../chat/request-persistence', () => ({ saveAssistantMessage: async () => 'msg-1' }));
let prepare: () => Promise<void> = async () => undefined;
jest.mock('../../chat/slash-command', () => ({ ...jest.requireActual('../../chat/slash-command'), applySlashCommand: async (m: string) => { await prepare(); return m; } }));
jest.mock('../ws-auth', () => ({
    authenticateWebSocket: jest.fn(async () => ({ userId: 'u1', userRole: 'user', authMethod: 'cookie' })),
    refreshWebSocketAuthentication: jest.fn(),
}));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({ buildWebSearchContext: async () => ({ webSearchContext: '', sources: [] }) }));
jest.mock('../../services/chat-service/turn-integrations', () => ({ collectContextRefs: () => undefined, collectTurnContexts: async () => ({ sources: [] }) }));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../chat/model-selector', () => ({ selectOptimalModel: async () => ({ model: 'm1', reason: '' }) }));
jest.mock('../../data/conversation-debug-queue', () => ({ enqueueDebugCapture: async () => null, DEBUG_QUEUE_TTL_MS: { 'auto-error': 1 } }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ listTools: async () => [], onChatStart: async () => undefined, onChatEnd: async () => undefined }) }));
jest.mock('../../security/cors-policy', () => ({ isOriginAllowed: () => true }));
jest.mock('../../monitoring/analytics', () => ({
    getAnalyticsSystem: () => ({ startSession: jest.fn(), endSession: jest.fn(), incrementSessionQuery: jest.fn() }),
}));

import { WebSocketHandler } from '../handler';
import { getInFlightStreamRegistry } from '../ws-stream-registry';
import { emitUserAuthRevoked } from '../../utils/event-bus';

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !cond(); i++) await wait(10);
    expect(cond()).toBe(true);
}

let wss: WebSocketServer;
let handler: WebSocketHandler;
const clients: WebSocket[] = [];
const registry = getInFlightStreamRegistry();
let saved = 0;

beforeEach(async () => {
    saved = 0;
    prepare = async () => undefined;
    // 멈추면 150ms 뒤에 저장을 마친다
    processChat.mockReset().mockImplementation(({ abortSignal }: { abortSignal: AbortSignal }) => new Promise((_resolve, reject) => {
        abortSignal.addEventListener('abort', () => { setTimeout(() => { saved += 1; reject(new Error('ABORTED')); }, 150); });
    }));
    wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.once('listening', r));
    handler = new WebSocketHandler(wss, Object.assign(new EventEmitter(), { clusterName: 't', getStats: () => ({}), getNodes: () => [] }) as unknown as ClusterManager);
});
afterEach(async () => {
    for (const c of clients.splice(0)) c.terminate();
    await wait(200);
    handler.stopHeartbeat();
    (registry as unknown as { closing: boolean }).closing = false;
    await new Promise<void>((r) => wss.close(() => r()));
});

async function open(): Promise<{ client: WebSocket; received: Array<Record<string, unknown>>; end: () => string | null }> {
    const client = new WebSocket(`ws://127.0.0.1:${(wss.address() as { port: number }).port}/`);
    clients.push(client);
    const received: Array<Record<string, unknown>> = [];
    let end: string | null = null;
    client.on('message', (d) => received.push(JSON.parse(d.toString()) as Record<string, unknown>));
    client.once('close', (c, r) => { end = `${c} ${r.toString()}`; });
    await until(() => end !== null || received.some((m) => m.type === 'build_id'));
    return { client, received, end: () => end };
}
const ask = (c: WebSocket): void => c.send(JSON.stringify({ type: 'chat', message: 'q', model: 'm1', sessionId: '11111111-1111-4111-8111-111111111111' }));

it('저장을 기다리는 동안 새 연결은 닫고, 열린 연결의 새 질문과 이어받기는 받지 않는다', async () => {
    const [a, b, c] = [await open(), await open(), await open()];
    ask(a.client);
    await until(() => processChat.mock.calls.length === 1);
    const stopped = registry.stopAll(2000);
    const late = await open();
    ask(b.client);
    c.client.send(JSON.stringify({ type: 'resume' }));
    await until(() => b.end() !== null && c.end() !== null);
    expect([late.end(), b.end(), c.end()]).toEqual(Array(3).fill('1001 server_shutdown'));
    expect(await stopped).toBe(1);
    expect([processChat.mock.calls.length, saved]).toEqual([1, 1]);
    expect(c.received.some((m) => m.type === 'stream_resume')).toBe(false);
});

it('꺼지기 전에 받아 준비하던 질문은 시작하지 않는다', async () => {
    let ready!: () => void;
    let preparing = false;
    prepare = () => new Promise((r) => { preparing = true; ready = r; });
    const a = await open();
    ask(a.client);
    await until(() => preparing);
    expect(await registry.stopAll(500)).toBe(0);
    ready();
    await wait(50);
    expect([processChat.mock.calls.length, registry.size]).toEqual([0, 0]);
});

it('기다리는 동안 폐기된 계정의 연결은 바로 닫는다', async () => {
    const [a, idle] = [await open(), await open()];
    ask(a.client);
    await until(() => processChat.mock.calls.length === 1);
    const stopped = registry.stopAll(2000);
    emitUserAuthRevoked({ userId: 'u1', reason: 'account_disabled' });
    await until(() => idle.end() !== null);
    expect(idle.end()).toBe('1008 auth_revoked');
    await stopped;
    expect(saved).toBe(1);
});
