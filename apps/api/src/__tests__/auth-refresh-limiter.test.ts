/**
 * 토큰 갱신 전용 레이트 리밋(보안 점검 H-1) — 사용자·주소마다 센다.
 * 매 초 갱신해 "지금 이 초에 발급된 토큰"을 계속 쥐고 있지 못하게 하되, 정상 갱신과 남의 예산은 건드리지 않는다.
 */
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { resetKeyValueStoreForTests } from '../storage';
import { getConfig } from '../config/env';
import { RL_AUTH_REFRESH } from '../config/rate-limits';
import { refreshLimiter } from '../middlewares/refresh-limiter';
import { createAuthController } from '../controllers/auth.controller';

const sign = (userId: string, opts: { secret?: string; expiresIn?: number } = {}) =>
    jwt.sign({ userId, type: 'refresh' }, opts.secret ?? getConfig().jwtSecret, { jwtid: randomUUID(), expiresIn: opts.expiresIn ?? 3600 });

function makeApp() {
    const app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use(cookieParser());
    app.post('/api/auth/refresh', refreshLimiter, (_req, res) => { res.json({ ok: true }); });
    return app;
}
const app = makeApp();
const call = (token: string | undefined, ip = '203.0.113.20', via: 'body' | 'cookie' = 'body') => {
    const r = request(app).post('/api/auth/refresh').set('X-Forwarded-For', ip);
    if (via === 'cookie') return r.set('Cookie', `refresh_token=${token}`).send({});
    return r.send(token === undefined ? {} : { refreshToken: token });
};
const spend = async (n: number, make: () => Promise<{ status: number }>) => {
    for (let i = 0; i < n; i++) expect((await make()).status).toBe(200);
};

describe('POST /api/auth/refresh 레이트 리밋', () => {
    beforeEach(() => resetKeyValueStoreForTests());

    it('회전된 새 토큰으로 이어 불러도 같은 사용자로 세어 상한에서 막는다(쿠키·본문 모두)', async () => {
        await spend(RL_AUTH_REFRESH.userLimit - 1, () => call(sign('u-1')));
        await spend(1, () => call(sign('u-1'), undefined, 'cookie'));
        const blocked = await call(sign('u-1'));
        expect(blocked.status).toBe(429);
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
        expect((await call(sign('u-1'), undefined, 'cookie')).status).toBe(429);
    });

    it('같은 주소의 다른 사용자와, 다른 주소의 같은 사용자는 막지 않는다', async () => {
        await spend(RL_AUTH_REFRESH.userLimit, () => call(sign('u-2')));
        expect((await call(sign('u-3'))).status).toBe(200);
        // 폐기된 토큰을 쥔 사람이 다른 곳에서 예산을 다 써도 주인의 갱신은 된다
        expect((await call(sign('u-2'), '203.0.113.21')).status).toBe(200);
    });

    it('만료된 토큰도 그 사용자로 세고, 서명이 다르거나 없는 토큰은 주소로 센다', async () => {
        await spend(RL_AUTH_REFRESH.userLimit, () => call(sign('u-4', { expiresIn: -10 })));
        expect((await call(sign('u-4'))).status).toBe(429);
        await spend(RL_AUTH_REFRESH.ipLimit - 1, () => call(sign('u-5', { secret: 'y'.repeat(40) })));
        await spend(1, () => call(undefined));
        expect((await call(sign('u-6', { secret: 'y'.repeat(40) }))).status).toBe(429);
        expect((await call(sign('u-5'))).status).toBe(200);
    });

    it('인증 라우터의 /refresh 에 걸려 있다', () => {
        const router = createAuthController(0) as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: unknown }> } }> };
        const route = router.stack.find((layer) => layer.route?.path === '/refresh')?.route;
        expect(route?.stack[0].handle).toBe(refreshLimiter);
    });
});
