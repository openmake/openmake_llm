/**
 * 익명 대화 이어받기의 레이트 리밋 — 웹이 화면을 불러올 때마다 부르는 요청이 전송 예산을 먹지 않고, 대입을 막는 한도는 남는다.
 */
process.env.JWT_SECRET = 'test-secret-for-session-claim-limiter';
jest.mock('../config', () => ({
    getConfig: () => ({ storageBackend: 'memory', redisUrl: '', trustedProxies: [] }),
}));
// 토큰은 실제로 서명하고 확인한다 — DB 를 읽는 폐기 목록만 흉내 낸다
jest.mock('../data/models/token-blacklist', () => ({ getTokenBlacklist: () => ({ has: async () => false }) }));

import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { RL_CHAT, RL_SESSION_CLAIM } from '../config/rate-limits';
import { resetKeyValueStoreForTests } from '../storage';

const { chatLimiter } = require('../middlewares/rate-limiters');
const { countSessionClaimsApart } = require('../middlewares/session-claim-limiter');

const app = express();
app.set('trust proxy', true);
app.use('/api/chat', countSessionClaimsApart(chatLimiter));
app.use((_req, res) => { res.json({ ok: true }); });

const CLAIM = '/api/chat/sessions/claim';
const bearer = (userId: string) => `Bearer ${jwt.sign({ userId, email: 'name@example.com', role: 'user', type: 'access' }, process.env.JWT_SECRET!, { expiresIn: '15m', jwtid: userId })}`;
const post = (path: string, headers: Record<string, string>) => request(app).post(path).set(headers).send({});
/** n 번 보낸 응답 가운데 통과한 수 */
async function passed(n: number, path: string, headers: (i: number) => Record<string, string>): Promise<number> {
    let ok = 0;
    for (let i = 0; i < n; i++) if ((await post(path, headers(i))).status === 200) ok++;
    return ok;
}

beforeEach(() => resetKeyValueStoreForTests());

describe('익명 대화 이어받기의 한도', () => {
    const user = (id: string) => () => ({ Authorization: bearer(id), 'X-Forwarded-For': '203.0.113.50' });

    it('화면을 잇달아 불러와도 이어받기가 막히지 않고, 그 뒤의 전송 예산도 그대로다', async () => {
        expect(RL_SESSION_CLAIM.userLimit).toBeGreaterThan(RL_CHAT.userLimit);
        expect(await passed(RL_SESSION_CLAIM.userLimit, CLAIM, user('u1'))).toBe(RL_SESSION_CLAIM.userLimit);
        expect(await passed(RL_CHAT.chatLimit, '/api/chat', user('u1'))).toBe(RL_CHAT.chatLimit);
    });

    it('이어받기에도 한도가 있고, 다른 사용자의 몫은 건드리지 않는다', async () => {
        expect(await passed(RL_SESSION_CLAIM.userLimit + 3, CLAIM, user('u1'))).toBe(RL_SESSION_CLAIM.userLimit);
        const blocked = await post(CLAIM, user('u1')());
        expect(blocked.status).toBe(429);
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
        expect((await post(CLAIM, user('u2')())).status).toBe(200);
    });

    it('전송 예산을 다 써도 이어받기는 된다', async () => {
        await passed(RL_CHAT.chatLimit + 1, '/api/chat', user('u1'));
        expect((await post('/api/chat', user('u1')())).status).toBe(429);
        expect((await post(CLAIM, user('u1')())).status).toBe(200);
    });

    it('경로의 대소문자나 끝 빗금을 바꿔도 같은 한도로 센다', async () => {
        const paths = [CLAIM, `${CLAIM}/`, '/api/chat/Sessions/Claim', `${CLAIM}?a=1`];
        let ok = 0;
        for (let i = 0; i < RL_SESSION_CLAIM.userLimit + 8; i++) if ((await post(paths[i % paths.length], user('u1')())).status === 200) ok++;
        expect(ok).toBe(RL_SESSION_CLAIM.userLimit);
        expect((await post('/api/chat', user('u1')())).status).toBe(200);
    });

    it('로그인하지 않았거나 토큰·API 키를 지어내 바꿔 보내면 IP 로 센다', async () => {
        const fake = (i: number) => ({
            Authorization: `Bearer a.${i}.c`, 'X-API-Key': `omk_live_${String(i).padStart(32, '0')}`, 'X-Forwarded-For': '203.0.113.51',
        });
        expect(await passed(RL_SESSION_CLAIM.ipLimit + 5, CLAIM, fake)).toBe(RL_SESSION_CLAIM.ipLimit);
    });

    it('이어받기가 아닌 대화 쓰기는 전처럼 전송과 함께 센다', async () => {
        await passed(RL_CHAT.userLimit, '/api/chat/sessions', user('u1'));
        await passed(RL_CHAT.userLimit, '/api/chat/sessions/claim/x', user('u1'));
        expect((await post('/api/chat', user('u1')())).status).toBe(429);
    });
});
