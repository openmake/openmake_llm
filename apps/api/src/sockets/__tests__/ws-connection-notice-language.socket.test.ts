/**
 * WS 연결 단계 오류 안내의 언어 — 실제 ws 서버·클라이언트로 실제 WebSocketHandler 를 돈다(2026-12-05).
 *  - 연결 주소 쿼리 `?uiLanguage=` 에 서버 문구가 있으면 그 언어, 없거나 모르는 값이면 한국어(종전 문구).
 *  - chat 요청의 uiLanguage 가 연결의 안내 언어를 바꾼다(웹은 화면 언어를 바꿔도 다시 연결하지 않는다).
 * 막은 것: 인증·Origin 판정·도구 목록·채팅 처리·분석 집계.
 */
process.env.WS_MAX_MESSAGE_CHARS = '64'; // 한도는 모듈을 읽을 때 정해진다 — require 전에 낮춘다

import { EventEmitter } from 'events';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClusterManager } from '../../cluster/manager';

type AuthResult = { userId: string | null; userRole: string; authMethod?: string; tokenExpiresAtMs?: number };
let authResult: AuthResult = { userId: 'u-lang', userRole: 'user', authMethod: 'cookie' };
let holdAuth = false;
let releaseAuth: () => void = () => {};
let originAllowed = true;
jest.mock('../ws-auth', () => ({
    authenticateWebSocket: jest.fn(() => new Promise((resolve) => {
        releaseAuth = () => resolve(authResult);
        if (!holdAuth) releaseAuth();
    })),
    refreshWebSocketAuthentication: jest.fn(async () => ({ userId: null })),
}));
jest.mock('../../security/cors-policy', () => ({ isOriginAllowed: () => originAllowed }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ listTools: async () => [] }) }));
jest.mock('../ws-chat-handler', () => ({ handleChatMessage: jest.fn() }));
jest.mock('../../monitoring/analytics', () => ({
    getAnalyticsSystem: () => ({ startSession: jest.fn(), endSession: jest.fn(), incrementSessionQuery: jest.fn() }),
}));

const { WebSocketHandler } = require('../handler') as typeof import('../handler');
const { WS_LIMITS } = require('../../config/timeouts') as typeof import('../../config/timeouts');
const { WS_CONNECTION_ERROR_MESSAGES: M } = require('../ws-connection-locales') as typeof import('../ws-connection-locales');
const { handleChatMessage } = require('../ws-chat-handler') as { handleChatMessage: jest.Mock };

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
type Event = Record<string, unknown>;

describe('WS 연결 단계 오류 안내의 언어 (실제 소켓)', () => {
    let wss: WebSocketServer;
    let handler: InstanceType<typeof WebSocketHandler>;
    let port: number;
    const clients: WebSocket[] = [];

    beforeEach(async () => {
        authResult = { userId: 'u-lang', userRole: 'user', authMethod: 'cookie' };
        holdAuth = false;
        originAllowed = true;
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

    async function open(query = ''): Promise<{ client: WebSocket; received: Event[]; closed: Promise<number> }> {
        const client = new WebSocket(`ws://127.0.0.1:${port}/${query}`);
        clients.push(client);
        const received: Event[] = [];
        client.on('message', (d) => received.push(JSON.parse(d.toString())));
        const closed = new Promise<number>((r) => client.once('close', (code) => r(code)));
        await new Promise<void>((r, j) => { client.once('open', () => r()); client.once('error', j); });
        return { client, received, closed };
    }
    async function until(cond: () => boolean): Promise<void> {
        for (let i = 0; i < 200 && !cond(); i++) await wait(10);
    }
    const errors = (received: Event[]): unknown[] => received.filter((m) => m.type === 'error').map((m) => m.message);
    async function ready(query = ''): Promise<{ client: WebSocket; received: Event[]; closed: Promise<number> }> {
        const c = await open(query);
        await until(() => c.received.some((m) => m.type === 'build_id'));
        return c;
    }
    /** chat 을 보내고 서버가 넘겨받을 때까지 기다린다(언어 갱신은 넘기기 직전) */
    async function sendChat(c: { client: WebSocket }, extra: Record<string, unknown>): Promise<void> {
        const before = handleChatMessage.mock.calls.length;
        c.client.send(JSON.stringify({ type: 'chat', message: 'hi', ...extra }));
        await until(() => handleChatMessage.mock.calls.length > before);
        expect(handleChatMessage.mock.calls.length).toBe(before + 1);
    }
    /** 형식이 틀린 프레임 하나를 보내 받은 안내(연결의 지금 언어) */
    async function invalidFrameNotice(c: { client: WebSocket; received: Event[] }): Promise<unknown> {
        const before = errors(c.received).length;
        c.client.send('{not json');
        await until(() => errors(c.received).length > before);
        return errors(c.received)[before];
    }

    it.each([
        ['?uiLanguage=en', M.en.originRejected],
        ['?uiLanguage=ja', M.ja.originRejected],
        ['', '허용되지 않은 Origin이에요.'],
        ['?uiLanguage=xx', '허용되지 않은 Origin이에요.'],
        ['?uiLanguage=__proto__', '허용되지 않은 Origin이에요.'],
    ])('Origin 거부 — 연결 주소 %p → 그 언어, 없거나 모르는 값이면 한국어', async (query, expected) => {
        originAllowed = false;
        const { received, closed } = await open(query);
        await closed;
        expect(errors(received)).toEqual([expected]);
    });

    it('연결할 때 토큰이 이미 만료됐으면 연결 주소의 언어로 알리고 닫는다', async () => {
        authResult = { ...authResult, tokenExpiresAtMs: Date.now() - 1000 };
        const { received, closed } = await open('?uiLanguage=de');
        expect(await closed).toBe(1008);
        expect(errors(received)).toEqual([M.de.tokenExpired]);
    });

    it('연결 뒤 메시지 단계(형식 오류·type 없음·크기 초과·빈도 초과)도 연결 주소의 언어', async () => {
        const c = await ready('?uiLanguage=en');
        expect(await invalidFrameNotice(c)).toBe(M.en.invalidMessage);

        c.client.send(JSON.stringify({ noType: true }));
        await until(() => errors(c.received).length >= 2);
        c.client.send('x'.repeat(WS_LIMITS.MAX_MESSAGE_CHARS + 1));
        await until(() => errors(c.received).length >= 3);
        expect(errors(c.received).slice(1, 3)).toEqual([M.en.invalidMessage, M.en.messageTooLarge]);

        for (let i = 0; i <= WS_LIMITS.MESSAGE_RATE_MAX_PER_WINDOW; i++) c.client.send(JSON.stringify({ type: 'noop' }));
        await until(() => errors(c.received).includes(M.en.messageRateLimited));
        expect(errors(c.received)).toContain(M.en.messageRateLimited);
    });

    it('인증 갱신 실패도 연결 주소의 언어', async () => {
        const c = await ready('?uiLanguage=zh');
        c.client.send(JSON.stringify({ type: 'refresh', authToken: 'not-a-token' }));
        expect(await c.closed).toBe(1008);
        expect(errors(c.received)).toEqual([M.zh.authRefreshFailed]);
    });

    it('인증 전 버퍼 상한을 넘으면 연결 주소의 언어로 알리고 1009 로 닫는다', async () => {
        holdAuth = true;
        const c = await open('?uiLanguage=fr');
        for (let i = 0; i <= WS_LIMITS.EARLY_BUFFER_MAX_FRAMES; i++) c.client.send(JSON.stringify({ type: 'noop' }));
        expect(await c.closed).toBe(1009);
        releaseAuth();
        expect(errors(c.received)).toEqual([M.fr.earlyBufferOverflow]);
    });

    it('chat 요청의 uiLanguage 가 연결의 안내 언어를 바꾼다 — 모르는 값·없는 값이면 그대로', async () => {
        const c = await ready('?uiLanguage=en');
        await sendChat(c, { uiLanguage: 'de' });
        expect(await invalidFrameNotice(c)).toBe(M.de.invalidMessage);
        await sendChat(c, { uiLanguage: 'xx' });
        expect(await invalidFrameNotice(c)).toBe(M.de.invalidMessage);
        await sendChat(c, {});
        expect(await invalidFrameNotice(c)).toBe(M.de.invalidMessage);
    });

    it('화면 언어를 보내지 않는 클라이언트(iOS·CLI)는 한국어 그대로', async () => {
        const c = await ready();
        await sendChat(c, {});
        expect(await invalidFrameNotice(c)).toBe('잘못된 메시지 형식이에요.');
    });
});
