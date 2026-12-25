/**
 * 로그인 확인(GET /api/auth/me)의 레이트 리밋 — 액세스 토큰이 만료된 사람이 같은 주소의 손님과 한 몫을 다투지 않는다.
 * 앱이 쓰는 설정(setupParsersAndLimiting)에 그대로 걸어 본다.
 */
process.env.JWT_SECRET = 'auth-me-limiter-test-secret';
process.env.RL_AUTH_ME = '3';
process.env.RL_AUTH_ME_IP = '5';
process.env.RL_AUTH_LOGIN = '2';
process.env.RL_AUTH_IP = '4';
jest.mock('../config', () => ({
    getConfig: () => ({ storageBackend: 'memory', redisUrl: '', trustedProxies: ['loopback'] }),
}));
// 토큰은 실제로 서명하고 확인한다 — 폐기 목록만 흉내 낸다
jest.mock('../data/models/token-blacklist', () => ({ getTokenBlacklist: () => ({ has: async () => false }) }));
// 인증 리미터는 실제 것이고, 나머지 미들웨어는 지나가게만 한다
jest.mock('../middlewares/index', () => new Proxy({}, {
    get: (_t, name) => {
        if (name === '__esModule') return false;
        if (name === 'authLimiter') return jest.requireActual('../middlewares/rate-limiters').authLimiter;
        return (_req: unknown, _res: unknown, next: () => void) => next();
    },
}));

import { randomUUID } from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { AUTH_COOKIES } from '../config/security';
import { setupParsersAndLimiting } from '../middlewares/setup';
import { resetKeyValueStoreForTests } from '../storage';

const [USER, ADDRESS] = [3, 5];
const app = express();
setupParsersAndLimiting(app);
app.use((_req, res) => { res.json({ ok: true }); });

const sign = (userId: string, type: 'access' | 'refresh', opts: { secret?: string; expiresIn?: number } = {}): string =>
    jwt.sign({ userId, email: 'name@example.com', role: 'user', type }, opts.secret ?? 'auth-me-limiter-test-secret', { jwtid: randomUUID(), expiresIn: opts.expiresIn ?? 900 });
type Cookies = { access?: string; refresh?: string };
const send = (method: 'get' | 'post', path: string, { access, refresh }: Cookies = {}, ip = '203.0.113.70') => request(app)[method](path).set('X-Forwarded-For', ip)
    .set('Cookie', [...(access ? [`${AUTH_COOKIES.ACCESS}=${access}`] : []), ...(refresh ? [`${AUTH_COOKIES.REFRESH}=${refresh}`] : [])].join('; '));
/** n 번 불러 지나간 수 */
async function passed(n: number, cookies: () => Cookies = () => ({}), path = '/api/auth/me', ip?: string): Promise<number> {
    let ok = 0;
    for (let i = 0; i < n; i++) if ((await send('get', path, cookies(), ip)).status === 200) ok++;
    return ok;
}

beforeEach(() => resetKeyValueStoreForTests());

it('손님들이 주소 몫을 다 써도, 돌아온 사람은 refresh 쿠키의 사용자 몫으로 확인된다', async () => {
    expect(await passed(ADDRESS + 2)).toBe(ADDRESS);
    // 액세스 토큰이 쿠키에서 사라졌거나(수명이 끝남) 만료된 채 남아 있다
    expect(await passed(1, () => ({ refresh: sign('u-1', 'refresh') }))).toBe(1);
    expect(await passed(1, () => ({ access: sign('u-2', 'access', { expiresIn: -10 }), refresh: sign('u-2', 'refresh') }))).toBe(1);
    expect(await passed(1, () => ({ access: sign('u-3', 'access') }))).toBe(1);
});

it('한 사람은 새 refresh 토큰으로 바꿔 불러도 사용자 몫까지고, 다른 사람과 다른 주소의 같은 사람은 막지 않는다', async () => {
    expect(await passed(USER + 2, () => ({ refresh: sign('u-1', 'refresh') }))).toBe(USER);
    expect(await passed(1, () => ({ refresh: sign('u-2', 'refresh') }))).toBe(1);
    expect(await passed(1, () => ({ refresh: sign('u-1', 'refresh') }), undefined, '203.0.113.71')).toBe(1);
    // 다른 곳에서 옛 토큰으로 몫을 다 써도, 로그인한 화면의 몫은 그대로다
    expect(await passed(USER + 1, () => ({ access: sign('u-1', 'access'), refresh: sign('u-1', 'refresh') }))).toBe(USER);
});

it.each<[string, (i: string) => Cookies]>([
    ['서명이 다른 refresh', (i) => ({ refresh: sign(i, 'refresh', { secret: 'x'.repeat(40) }) })],
    ['토큰이 아닌 글자', (i) => ({ refresh: `not-a-token-${i}` })],
    ['refresh 자리에 넣은 다른 종류의 토큰', (i) => ({ refresh: sign(i, 'access') })],
])('지어낸 쿠키로는 몫을 늘리지 못한다 — %s 는 주소로 센다', async (_name, cookies) => {
    let i = 0;
    expect(await passed(ADDRESS + 3, () => cookies(`u-${i++}`))).toBe(ADDRESS);
    expect(await passed(1)).toBe(0);
});

it('막히면 언제 다시 물을지 알린다', async () => {
    await passed(ADDRESS);
    const blocked = await send('get', '/api/auth/me');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
});

it('로그인 확인과 다른 인증 요청은 서로의 몫을 쓰지 않는다 — 끝 빗금과 대소문자를 바꿔도 같은 몫이다', async () => {
    expect(await passed(2) + await passed(2, undefined, '/api/auth/me/') + await passed(3, undefined, '/api/auth/ME')).toBe(ADDRESS);
    expect(await passed(6, undefined, '/api/auth/providers')).toBe(4);
    resetKeyValueStoreForTests();
    expect(await passed(6, undefined, '/api/auth/providers')).toBe(4);
    expect(await passed(1)).toBe(1);
});

it('로그인 시도는 종전대로 주소로 센다 — refresh 쿠키를 바꿔 가며 늘리지 못한다', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await send('post', '/api/auth/login', { refresh: sign(`u-${i}`, 'refresh') })).status);
    expect(statuses).toEqual([200, 200, 429, 429]);
});
