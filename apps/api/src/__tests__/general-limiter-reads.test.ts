/**
 * 일반 리미터(RL_GENERAL)의 읽기 예산 — 로그인 사용자는 한 경로만 읽어도 사용자 한도까지 쓴다. 익명·API 키의 읽기, 쓰기,
 * 인증·가입 경로의 한도는 느슨해지지 않는다. 리미터를 거는 자리까지 보려고 실제 setupParsersAndLimiting 을 쓴다.
 */
process.env.RL_GENERAL_IP = '4';
process.env.RL_GENERAL_USER = '9';
process.env.RL_AUTH_IP = '5';
process.env.RL_AUTH_LOGIN = '3';
process.env.RL_AUTH_REGISTER = '2';
jest.mock('../config', () => ({
    getConfig: () => ({ storageBackend: 'memory', redisUrl: '', trustedProxies: ['loopback'] }),
}));
// 일반·인증 리미터는 실제 것이고, 나머지 미들웨어(로그·CORS·다른 리미터)는 지나가게만 한다
jest.mock('../middlewares/index', () => new Proxy({}, {
    get: (_t, name) => {
        if (name === '__esModule') return false;
        if (name === 'generalLimiter' || name === 'authLimiter') return jest.requireActual('../middlewares/rate-limiters')[name];
        return (_req: unknown, _res: unknown, next: () => void) => next();
    },
}));

import express from 'express';
import request from 'supertest';
import { resetKeyValueStoreForTests } from '../storage';
import * as authCore from '../auth/auth-core';
import { setupParsersAndLimiting } from '../middlewares/setup';
import { authLimiter } from '../middlewares/rate-limiters';

type Method = 'get' | 'head' | 'post' | 'put' | 'delete';
/** 리미터는 로그인 확인보다 앞이라 토큰의 서명만 본다 — 시험은 토큰 글자를 그대로 사용자로 읽는다 */
const tokenOf = (user: string, role = 'user') => `${user}.${role}.sig`;
jest.spyOn(authCore, 'looksLikeJWT').mockImplementation((t) => t.split('.').length === 3);
jest.spyOn(authCore, 'verifyToken').mockImplementation(async (t) => { const [userId, role] = t.split('.'); return { userId, role } as never; });

function makeApp(): express.Express {
    const app = express();
    setupParsersAndLimiting(app);
    app.use('/api/setup', authLimiter); // 첫 관리자 만들기 — routes/setup 과 같은 자리
    app.use((_req, res) => { res.json({ ok: true }); });
    return app;
}
/** 같은 요청을 n 번 보내 지나간 수 */
async function passed(n: number, method: Method, path: string, headers: (i: number) => Record<string, string> = () => ({})): Promise<number> {
    const app = makeApp();
    let ok = 0;
    for (let i = 0; i < n; i++) if ((await request(app)[method](path).set({ 'X-Forwarded-For': '203.0.113.60', ...headers(i) })).status === 200) ok++;
    return ok;
}
const as = (user: string, role?: string) => () => ({ Authorization: `Bearer ${tokenOf(user, role)}` });
const apiKey = () => ({ 'X-API-Key': `omk_live_${'a'.repeat(32)}` });

beforeEach(() => resetKeyValueStoreForTests());

test.each([['user', 'get'], ['admin', 'get'], ['user', 'head']] as const)('로그인 사용자는 한 경로만 읽어도 사용자 한도까지 쓴다 — %s %s', async (role, method) => {
    expect(await passed(12, method, '/api/models', as('u1', role))).toBe(9);
});

test('사용자 한도는 경로를 합쳐 센다', async () => {
    expect(await passed(6, 'get', '/api/models', as('u1'))).toBe(6);
    expect(await passed(6, 'get', '/api/agents', as('u1'))).toBe(3);
});

test('익명과 API 키의 읽기는 IP 한도까지다', async () => {
    expect(await passed(12, 'get', '/api/models')).toBe(4);
    expect(await passed(12, 'get', '/api/models', apiKey)).toBe(4);
});

test.each(['post', 'put', 'delete'] as const)('쓰기는 로그인 사용자도 경로마다 IP 한도를 지킨다 — %s', async (method) => {
    expect(await passed(12, method, '/api/external-keys/one', as('u1'))).toBe(4);
});

describe('인증·가입 경로는 느슨해지지 않는다', () => {
    test.each([
        ['post', '/api/auth/login', 3], ['post', '/api/auth/register', 2], ['get', '/api/auth/callback/google', 5], ['get', '/api/setup/status', 4], ['post', '/api/setup/admin', 4],
    ] as const)('%s %s 는 익명에게 %i 회다', async (method, path, limit) => {
        expect(await passed(12, method, path)).toBe(limit);
    });

    test.each([['post', '/api/auth/login', 3], ['post', '/api/auth/register', 2], ['get', '/api/auth/callback/google', 5], ['get', '/api/setup/status', 5]] as const)('%s %s 는 로그인 토큰을 붙여도 %i 회다', async (method, path, limit) => {
        expect(await passed(12, method, path, as('u1'))).toBe(limit);
    });
});

test('사용자 한도를 IP 한도보다 낮게 줘도 익명의 몫은 줄지 않는다', async () => {
    process.env.RL_GENERAL_USER = '2';
    let limiter!: express.RequestHandler;
    try { jest.isolateModules(() => { limiter = require('../middlewares/rate-limiters').generalLimiter; }); } finally { process.env.RL_GENERAL_USER = '9'; }
    const app = express().use('/api', limiter, (_req, res) => { res.json({ ok: true }); });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await request(app).get('/api/models')).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(4);
});
