/**
 * 메모리·MCP 리미터의 읽기 예산 — 일반 리미터와 같이, 로그인 사용자는 한 경로만 읽어도 사용자 한도까지 쓴다. 익명·API 키의 읽기와 쓰기 한도는 그대로다.
 * 리미터를 거는 자리까지 보려고 실제 setupParsersAndLimiting 을 쓴다.
 */
process.env.JWT_SECRET = 'limiter-test-secret';
process.env.RL_MEMORY_IP = '4';
process.env.RL_MEMORY_USER = '9';
process.env.RL_MCP_IP = '4';
process.env.RL_MCP_USER = '9';
process.env.RL_MCP_MCP = '3';
jest.mock('../config', () => ({
    getConfig: () => ({ storageBackend: 'memory', redisUrl: '', trustedProxies: ['loopback'] }),
}));
// 토큰은 실제로 서명하고 확인한다 — DB 를 읽는 자리(폐기 목록·API 키)만 흉내 낸다
jest.mock('../data/models/token-blacklist', () => ({ getTokenBlacklist: () => ({ has: async () => false }) }));
jest.mock('../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ getApiKeyByHash: async () => ({}), listLiveApiKeyHashes: async () => [] }),
}));
// 두 리미터만 실제 것이고, 나머지 미들웨어(로그·CORS·다른 리미터)는 지나가게만 한다
jest.mock('../middlewares/index', () => new Proxy({}, {
    get: (_t, name) => {
        if (name === '__esModule') return false;
        if (name === 'memoryLimiter' || name === 'mcpLimiter') return jest.requireActual('../middlewares/rate-limiters')[name];
        return (_req: unknown, _res: unknown, next: () => void) => next();
    },
}));

import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { resetKeyValueStoreForTests } from '../storage';
import { resetKnownApiKeysForTests } from '../middlewares/known-api-key';
import { setupParsersAndLimiting } from '../middlewares/setup';

type Method = 'get' | 'head' | 'post' | 'put' | 'delete';
const as = (role = 'user') => ({ Authorization: `Bearer ${jwt.sign({ userId: 'u1', email: 'name@example.com', role, type: 'access' }, 'limiter-test-secret', { expiresIn: '15m', jwtid: 'u1' })}` });
const apiKey = { 'X-API-Key': `omk_live_${'a'.repeat(32)}` };

/** 같은 요청을 12번 보내 지나간 수 */
async function passed(method: Method, path: string, headers: Record<string, string> = {}): Promise<number> {
    const app = express();
    setupParsersAndLimiting(app);
    app.use((_req, res) => { res.json({ ok: true }); });
    let ok = 0;
    for (let i = 0; i < 12; i++) if ((await request(app)[method](path).set({ 'X-Forwarded-For': '203.0.113.60', ...headers })).status === 200) ok++;
    return ok;
}

beforeEach(() => { resetKeyValueStoreForTests(); resetKnownApiKeysForTests(); });

describe.each([['메모리', '/api/users/me/memories'], ['MCP', '/api/mcp/servers']])('%s 읽기', (_name, path) => {
    test.each([['user', 'get'], ['admin', 'get'], ['user', 'head']] as const)('로그인 사용자는 한 경로만 읽어도 사용자 한도까지다 — %s %s', async (role, method) => {
        expect(await passed(method, path, as(role))).toBe(9);
    });

    test('사용자 한도는 경로를 합쳐 센다', async () => {
        expect(await passed('get', path, as())).toBe(9);
        expect(await passed('get', `${path}/one`, as())).toBe(0);
    });

    test('익명과 API 키는 IP 한도까지다', async () => {
        expect(await passed('get', path)).toBe(4);
        expect(await passed('get', path, apiKey)).toBe(4);
    });
});

test.each([
    ['put', '/api/users/me/memories/one', 4], ['delete', '/api/users/me/memories/one', 4], ['put', '/api/mcp/servers/one', 4], ['delete', '/api/mcp/servers/one', 4], ['post', '/api/mcp/servers', 3],
] as const)('쓰기 한도는 그대로다 — %s %s 는 %i 회', async (method, path, limit) => {
    expect(await passed(method, path, as())).toBe(limit);
});
