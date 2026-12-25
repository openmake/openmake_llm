/**
 * API 키 스코프가 /api/v1 밖에서도 강제되는지(보안 점검 A1-5) — 실제 라우터·실제 키 인증 미들웨어, DB 경계만 막는다.
 *
 * 허용 목록은 CLI(apps/cli/src/api.ts)와 데스크톱 앱(openmake_code 의 omk-api/src/endpoints.rs)이 bridge 키로 부르는
 * 경로를 그대로 옮긴 것이다. 여기가 403 이 되면 이미 배포된 앱이 멈춘다.
 */
import express from 'express';
import request from 'supertest';

const mockKeys: Record<string, string[]> = { bridge: ['bridge'], chat: ['chat'], full: ['*'], both: ['chat', 'bridge'], empty: [] };
const mockDb = {
    getApiKeyByHash: async (hash: string) => (mockKeys[hash] ? { id: `key-${hash}`, user_id: 'u1', is_active: true, scopes: mockKeys[hash] } : undefined),
    getUserById: async () => ({ id: 'u1', username: 'u', email: 'u@example.com', role: 'user', is_active: true }),
    recordApiKeyUsage: async () => undefined,
};
jest.mock('../../data/models/unified-database', () => ({
    ...jest.requireActual('../../data/models/unified-database'),
    getUnifiedDatabase: () => mockDb,
    getPool: () => ({ query: async () => ({ rows: [], rowCount: 0 }), connect: async () => { throw new Error('no db in test'); } }),
}));
jest.mock('../../auth/api-key-utils', () => ({
    ...jest.requireActual('../../auth/api-key-utils'),
    isValidApiKeyFormat: () => true,
    hashApiKey: (k: string) => k.replace('omk_live_', ''),
}));
const mockAudit = jest.fn();
jest.mock('../../security/security-audit', () => ({
    ...jest.requireActual('../../security/security-audit'),
    auditHttpDenied: (...a: unknown[]) => mockAudit(...a),
}));

import chatRouter from '../../routes/chat.routes';
import agentTaskRouter from '../../routes/agent-task.routes';
import { agentTaskShareRouter } from '../../routes/agent-task-share.routes';
import { agentTaskSubagentRouter } from '../../routes/agent-task-subagent.routes';
import apiKeysRouter from '../../routes/api-keys.routes';
import localBridgeRouter from '../../routes/local-bridge.routes';
import rsiRouter from '../../routes/rsi.routes';
import v1Router from '../../routes/v1';
import { errorHandler } from '../../utils/error-handler';

const app = express();
app.use(express.json());
app.use('/api/chat', chatRouter);
app.use('/api/v1', v1Router);
app.use('/api/api-keys', apiKeysRouter);
app.use('/api', agentTaskShareRouter);
app.use('/api/agent-tasks', agentTaskSubagentRouter);
app.use('/api/agent-tasks', agentTaskRouter);
app.use('/api/local-bridge', localBridgeRouter);
app.use('/api/rsi', rsiRouter);
app.use(errorHandler);

type Call = readonly [method: 'get' | 'post' | 'delete', path: string];
const call = ([method, path]: Call, key?: string) => {
    const r = request(app)[method](path);
    if (key) r.set('X-API-Key', `omk_live_${key}`);
    return method === 'get' ? r : r.send({});
};

/** CLI·데스크톱 앱이 bridge 키로 부르는 경로 전부 */
const BRIDGE_CLIENT_CALLS: readonly Call[] = [
    ['post', '/api/agent-tasks'], ['get', '/api/agent-tasks?executor=local'], ['get', '/api/agent-tasks/t1'],
    ['post', '/api/agent-tasks/t1/execute'], ['get', '/api/agent-tasks/t1/steps'], ['get', '/api/agent-tasks/t1/subagents'],
    ['post', '/api/agent-tasks/t1/resume'], ['post', '/api/agent-tasks/t1/approvals/auto-approve'],
    ['get', '/api/agent-tasks/approvals/pending'], ['post', '/api/agent-tasks/approvals/a1/approve'],
    ['post', '/api/agent-tasks/approvals/a1/reject'], ['post', '/api/agent-tasks/approvals/a1/answer'],
    ['get', '/api/agent-tasks/t1/share'], ['post', '/api/agent-tasks/t1/share'], ['delete', '/api/agent-tasks/t1/share'],
    ['post', '/api/agent-tasks/t1/share/preview'], ['get', '/api/shared-tasks/s1'], ['get', '/api/shared-tasks/s1/artifacts/0/open'],
    ['get', '/api/local-bridge/status'], ['get', '/api/local-bridge/folders?deviceId=d1'],
    ['post', '/api/rsi/evidence'], ['get', '/api/rsi/guidance?client=omk-code&surface=code_agent'], ['get', '/api/rsi/collection'],
];
const CHAT_CALLS: readonly Call[] = [['post', '/api/chat'], ['post', '/api/chat/stream'], ['post', '/api/chat/structured']];
const SCREEN_CALLS: readonly Call[] = [
    ['get', '/api/agent-tasks/t1/browser-session'], ['post', '/api/agent-tasks/t1/browser-session'],
    ['get', '/api/agent-tasks/t1/browser-session/screenshot'], ['post', '/api/agent-tasks/t1/browser-session/input'],
    ['post', '/api/agent-tasks/t1/browser-session/release'], ['delete', '/api/agent-tasks/t1/browser-session'],
    ['get', '/api/agent-tasks/t1/browser-session/stream?view=live'], ['get', '/api/agent-tasks/t1/live'],
    ['get', '/api/agent-tasks/t1/Browser-Session/screenshot'],
];
const label = (calls: readonly Call[]) => calls.map((c) => [`${c[0].toUpperCase()} ${c[1]}`, c] as const);

beforeEach(() => mockAudit.mockClear());

describe('bridge 키', () => {
    test.each(label(BRIDGE_CLIENT_CALLS))('%s — 앱이 쓰는 경로는 열려 있다', async (_name, c) => {
        expect([401, 403]).not.toContain((await call(c, 'bridge')).status);
    });

    test.each(label(CHAT_CALLS))('%s — 토큰을 쓰는 추론은 403 이고 감사에 남는다', async (_name, c) => {
        expect((await call(c, 'bridge')).status).toBe(403);
        expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'api_key_scope', { details: { scope: 'chat', apiKeyId: 'key-bridge' } });
    });

    test.each(label(SCREEN_CALLS))('%s — 로그인된 화면은 403', async (_name, c) => {
        expect((await call(c, 'bridge')).status).toBe(403);
    });
});

describe('chat 키', () => {
    test.each(label(CHAT_CALLS))('%s — 스코프를 통과한다(본문이 비어 400)', async (_name, c) => {
        expect((await call(c, 'chat')).status).toBe(400);
    });

    test.each(label([...BRIDGE_CLIENT_CALLS, ...SCREEN_CALLS]))('%s — 403', async (_name, c) => {
        expect((await call(c, 'chat')).status).toBe(403);
    });

    test('키를 새로 발급하지 못한다 — 전체 권한 키를 만들어 스코프를 벗어나는 길', async () => {
        const create = (key: string) => request(app).post('/api/v1/api-keys').set('X-API-Key', `omk_live_${key}`).send({});
        expect((await create('chat')).status).toBe(403);
        expect((await create('both')).status).toBe(403);
        expect((await create('full')).status).not.toBe(403);
    });
});

describe('스코프가 빈 키 — 전체 권한이 아니라 권한 없음이다', () => {
    const OTHER_CALLS: readonly Call[] = [['get', '/api/v1/models'], ['get', '/api/v1/usage'], ['post', '/api/v1/chat/completions'], ['post', '/api/v1/api-keys']];
    test.each(label([...CHAT_CALLS, ...BRIDGE_CLIENT_CALLS, ...SCREEN_CALLS, ...OTHER_CALLS]))('%s — 403 이고 감사에 남는다', async (_name, c) => {
        expect((await call(c, 'empty')).status).toBe(403);
        expect(mockAudit).toHaveBeenCalledWith(expect.anything(), 'api_key_scope', { details: expect.objectContaining({ apiKeyId: 'key-empty' }) });
    });
});

describe('키 값 확인(reveal)은 웹 세션 전용 — 스코프 표의 "키 발급·수정" 을 물려받지 않는다', () => {
    const reveal = (base: string, key: string, header: 'X-API-Key' | 'Authorization') => request(app).post(`${base}/k1/reveal`)
        .set(header, header === 'Authorization' ? `Bearer omk_live_${key}` : `omk_live_${key}`).send({ password: 'x' });

    test.each(['X-API-Key', 'Authorization'] as const)('전체 권한 키도 두 마운트에서 모두 거절한다 (%s)', async (header) => {
        for (const base of ['/api/api-keys', '/api/v1/api-keys']) {
            const r = await reveal(base, 'full', header);
            expect(r.status).toBe(403);
            expect(r.body.error.code).toBe('SESSION_REQUIRED');
        }
    });

    test.each(['bridge', 'chat', 'both'])('좁힌 키(%s)도 두 마운트에서 모두 거절한다', async (key) => {
        for (const base of ['/api/api-keys', '/api/v1/api-keys']) expect((await reveal(base, key, 'X-API-Key')).status).toBe(403);
    });
});

describe('RSI 신호 수집과 미리 받기는 본인만 바꾼다 — 어떤 키로도 바꿀 수 없다', () => {
    const cases = ['full', 'bridge', 'chat', 'both'].flatMap((key) => (['X-API-Key', 'Authorization'] as const).map((header) => [key, header] as const));
    test.each(cases)('%s 키(%s)는 401', async (key, header) => {
        const value = header === 'Authorization' ? `Bearer omk_live_${key}` : `omk_live_${key}`;
        for (const [path, body] of [['/api/rsi/collection', { collecting: false }], ['/api/rsi/canary', { opted_in: true }]] as const) {
            expect((await request(app).put(path).set(header, value).send(body)).status).toBe(401);
        }
        expect((await request(app).get('/api/rsi/canary').set(header, value)).status).toBe(401);
        expect((await request(app).post('/api/rsi/collection/notice-seen').set(header, value).send({ version: 1 })).status).toBe(401);
    });
});

describe('전체 권한 키와 키 없는 요청은 종전대로', () => {
    test.each(label([...CHAT_CALLS, ...BRIDGE_CLIENT_CALLS, ...SCREEN_CALLS]))('%s — 전체 권한 키는 막지 않는다', async (_name, c) => {
        const r = await call(c, 'full');
        expect(r.status).not.toBe(401);
        expect(JSON.stringify(r.body)).not.toMatch(/API key/);
    });

    test.each(label(CHAT_CALLS))('%s — 키 없는 요청은 스코프를 묻지 않는다', async (_name, c) => {
        expect((await call(c)).status).toBe(400);
    });
});
