/**
 * 레이트리밋 격리 — 2026-08-26 운영 실측으로 드러난 3가지 결함의 회귀 고정.
 *
 * ① 리미터끼리 카운터를 공유해 무관한 트래픽이 남의 예산을 먹었다
 * ② API key 클라이언트(CLI·데스크톱)가 프록시 IP 버킷에 섞여 남의 요청으로 429 를 맞았다
 * ③ 프록시 뒤에서 실 클라이언트 IP 가 사라져 외부 사용자 전원이 한 버킷을 썼다
 */
jest.mock('../config', () => ({
    getConfig: () => ({ storageBackend: 'memory', redisUrl: '', trustedProxies: [] }),
}));
// 살아 있는 키인지는 DB 를 읽는다(known-api-key-limiter.test) — 여기서는 형식이 맞는 키를 살아 있는 것으로 본다
jest.mock('../middlewares/known-api-key', () => ({ isKnownApiKey: async (key: string) => /^omk_live_[a-f0-9]{16,}$/.test(key) }));
// 리미터의 신원 해석이 어떤 토큰에 JWT 검증을 시도하는지 관찰한다
const mockVerifyToken = jest.fn(async (_token: string): Promise<unknown> => null);
jest.mock('../auth/auth-core', () => ({
    ...jest.requireActual('../auth/auth-core'),
    verifyToken: (token: string) => mockVerifyToken(token),
}));

import express from 'express';
import request from 'supertest';
import { resetKeyValueStoreForTests } from '../storage';
import { RL_CHAT, RL_AGENT_TASK } from '../config/rate-limits';

const { chatLimiter, agentTaskLimiter } = require('../middlewares/rate-limiters');

function makeApp() {
    const app = express();
    app.set('trust proxy', true);
    app.use('/api/chat', chatLimiter);
    app.use('/api/agent-tasks', agentTaskLimiter);
    app.post('/api/chat', (_req, res) => res.json({ ok: true }));
    app.post('/api/agent-tasks/x/share', (_req, res) => res.json({ ok: true }));
    return app;
}

describe('레이트리밋 격리', () => {
    beforeEach(() => resetKeyValueStoreForTests());

    test('한 리미터를 소진해도 다른 리미터 예산은 남는다', async () => {
        const app = makeApp();
        const ip = '203.0.113.200';
        for (let i = 0; i < RL_CHAT.ipLimit + 2; i++) {
            await request(app).post('/api/chat').set('X-Forwarded-For', ip).send({});
        }
        expect((await request(app).post('/api/chat').set('X-Forwarded-For', ip).send({})).status).toBe(429);

        // 같은 IP·같은 창이지만 에이전트 작업 리미터는 독립 카운터를 써야 한다
        const other = await request(app).post('/api/agent-tasks/x/share').set('X-Forwarded-For', ip).send({});
        expect(other.status).toBe(200);
    });

    test('API key 클라이언트는 IP 버킷과 분리된다', async () => {
        const app = makeApp();
        const proxyIp = '::1'; // 프록시 뒤 — 모든 익명 트래픽이 여기로 모인다
        for (let i = 0; i < RL_AGENT_TASK.ipLimit + 2; i++) {
            await request(app).post('/api/agent-tasks/x/share').set('X-Forwarded-For', proxyIp).send({});
        }
        expect((await request(app).post('/api/agent-tasks/x/share').set('X-Forwarded-For', proxyIp).send({})).status).toBe(429);

        // 같은 경로·같은 IP 라도 API key 는 자기 키 해시로 센다
        const cli = await request(app).post('/api/agent-tasks/x/share')
            .set('X-Forwarded-For', proxyIp).set('X-API-Key', 'omk_live_a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1').send({});
        expect(cli.status).toBe(200);
    });

    test('서로 다른 API key 는 서로의 예산을 먹지 않는다', async () => {
        const app = makeApp();
        for (let i = 0; i < RL_AGENT_TASK.ipLimit + 2; i++) {
            await request(app).post('/api/agent-tasks/x/share').set('X-API-Key', 'omk_live_b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2').send({});
        }
        expect((await request(app).post('/api/agent-tasks/x/share').set('X-API-Key', 'omk_live_b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2').send({})).status).toBe(429);
        expect((await request(app).post('/api/agent-tasks/x/share').set('X-API-Key', 'omk_live_c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3').send({})).status).toBe(200);
    });

    test('루프백 peer 에서는 CF-Connecting-IP 로 클라이언트를 구분한다', async () => {
        const app = makeApp();
        // supertest 는 루프백에서 연결한다 — XFF 없이 CF 헤더만 준다
        for (let i = 0; i < RL_CHAT.ipLimit + 2; i++) {
            await request(app).post('/api/chat').set('CF-Connecting-IP', '198.51.100.7').send({});
        }
        expect((await request(app).post('/api/chat').set('CF-Connecting-IP', '198.51.100.7').send({})).status).toBe(429);
        // 다른 방문자는 영향 없다 — 이것이 안 되면 외부 사용자 전원이 한 버킷을 쓴다
        expect((await request(app).post('/api/chat').set('CF-Connecting-IP', '198.51.100.8').send({})).status).toBe(200);
    });

    test('IP 형태가 아닌 CF 헤더는 무시한다(헤더 원문이 키가 되지 않게)', async () => {
        const app = makeApp();
        const res = await request(app).post('/api/chat').set('CF-Connecting-IP', 'not-an-ip; drop table').send({});
        expect(res.status).toBe(200);
    });
});

describe('레이트리밋 신원 해석 — Bearer 토큰 종류', () => {
    beforeEach(() => {
        resetKeyValueStoreForTests();
        mockVerifyToken.mockClear();
    });

    test('Bearer API 키(omk_live_)는 JWT 검증을 타지 않는다', async () => {
        const app = makeApp();
        const res = await request(app).post('/api/chat')
            .set('X-Forwarded-For', '203.0.113.210')
            .set('Authorization', 'Bearer omk_live_d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4').send({});
        expect(res.status).toBe(200);
        expect(mockVerifyToken).not.toHaveBeenCalled();
    });

    test('Bearer 로 보낸 API 키도 IP 버킷이 아니라 자기 키 버킷으로 센다(X-API-Key 와 같다)', async () => {
        const app = makeApp();
        const proxyIp = '::1'; // 프록시 뒤 — 익명 트래픽이 모두 이 IP 버킷을 쓴다
        for (let i = 0; i < RL_AGENT_TASK.ipLimit + 2; i++) {
            await request(app).post('/api/agent-tasks/x/share').set('X-Forwarded-For', proxyIp).send({});
        }
        expect((await request(app).post('/api/agent-tasks/x/share').set('X-Forwarded-For', proxyIp).send({})).status).toBe(429);

        // Discord 봇·OpenAI SDK 는 Authorization: Bearer 가 표준 — 소진된 IP 버킷에 섞이면 안 된다
        const bot = await request(app).post('/api/agent-tasks/x/share')
            .set('X-Forwarded-For', proxyIp)
            .set('Authorization', 'Bearer omk_live_e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5').send({});
        expect(bot.status).toBe(200);
    });

    test('Bearer 키와 X-API-Key 로 보낸 같은 키는 한 버킷을 쓴다', async () => {
        const app = makeApp();
        const key = 'omk_live_f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6';
        for (let i = 0; i < RL_AGENT_TASK.ipLimit + 2; i++) {
            await request(app).post('/api/agent-tasks/x/share').set('Authorization', `Bearer ${key}`).send({});
        }
        expect((await request(app).post('/api/agent-tasks/x/share').set('X-API-Key', key).send({})).status).toBe(429);
        // 소진된 건 키 버킷이지 IP 버킷이 아니다
        expect((await request(app).post('/api/agent-tasks/x/share').send({})).status).toBe(200);
    });

    test('형식이 틀린 Bearer omk_live_ 값은 키 버킷을 만들지 않고 IP 로 센다', async () => {
        const app = makeApp();
        const ip = '203.0.113.212';
        for (let i = 0; i < RL_AGENT_TASK.ipLimit + 2; i++) {
            await request(app).post('/api/agent-tasks/x/share').set('X-Forwarded-For', ip).send({});
        }
        const res = await request(app).post('/api/agent-tasks/x/share')
            .set('X-Forwarded-For', ip).set('Authorization', 'Bearer omk_live_zz').send({});
        expect(res.status).toBe(429);
    });

    test('JWT 모양 Bearer 토큰은 여전히 verifyToken 으로 검증한다', async () => {
        const app = makeApp();
        const jwtLike = 'aaa.bbb.ccc';
        mockVerifyToken.mockResolvedValueOnce({ userId: 'u-1', role: 'user' });
        const res = await request(app).post('/api/chat')
            .set('X-Forwarded-For', '203.0.113.211')
            .set('Authorization', `Bearer ${jwtLike}`).send({});
        expect(res.status).toBe(200);
        expect(mockVerifyToken).toHaveBeenCalledWith(jwtLike);
    });
});
