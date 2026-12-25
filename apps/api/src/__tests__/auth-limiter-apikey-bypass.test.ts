/**
 * 로그인 리미터 우회 회귀(2026-10-09 점검 ③) — 검증되지 않은 X-API-Key 헤더가 액터 키가 되어
 * 요청마다 새 버킷이 생기면 loginLimit 이 무효가 된다.
 */
jest.mock('../config', () => ({
    getConfig: () => ({ storageBackend: 'memory', redisUrl: '', trustedProxies: [] }),
}));
// 살아 있는 키인지는 DB 를 읽는다(known-api-key-limiter.test) — 여기서는 형식이 맞는 키를 살아 있는 것으로 본다
jest.mock('../middlewares/known-api-key', () => ({ isKnownApiKey: async (key: string) => /^omk_live_[a-f0-9]{16,}$/.test(key) }));

import express from 'express';
import request from 'supertest';
import { resetKeyValueStoreForTests } from '../storage';
import { RL_AUTH, RL_AGENT_TASK, RL_RSI } from '../config/rate-limits';

const { authLimiter, agentTaskLimiter } = require('../middlewares/rate-limiters');
const { rsiLimiter } = require('../middlewares/rsi-limiter');

function makeApp() {
    const app = express();
    app.set('trust proxy', true);
    app.use('/api/auth', authLimiter);
    app.use('/api/agent-tasks', agentTaskLimiter);
    app.use('/api/rsi', rsiLimiter);
    app.post('/api/auth/login', (_req, res) => res.json({ ok: true }));
    app.post('/api/agent-tasks/x/share', (_req, res) => res.json({ ok: true }));
    app.post('/api/rsi/evidence', (_req, res) => res.json({ ok: true }));
    app.get('/api/rsi/guidance', (_req, res) => res.json({ ok: true }));
    return app;
}

describe('리미터 — X-API-Key 헤더 우회 차단', () => {
    beforeEach(() => resetKeyValueStoreForTests());

    test('로그인은 X-API-Key 를 매번 바꿔도 같은 IP 버킷으로 센다', async () => {
        const app = makeApp();
        const ip = '203.0.113.9';
        for (let i = 0; i < RL_AUTH.loginLimit; i++) {
            const r = await request(app).post('/api/auth/login')
                .set('X-Forwarded-For', ip).set('X-API-Key', `junk-${i}`).send({});
            expect(r.status).toBe(200);
        }
        const blocked = await request(app).post('/api/auth/login')
            .set('X-Forwarded-For', ip).set('X-API-Key', `junk-${RL_AUTH.loginLimit}`).send({});
        expect(blocked.status).toBe(429);
    });

    test('로그인은 유효 형식의 API 키라도 액터를 나누지 않는다', async () => {
        const app = makeApp();
        const ip = '203.0.113.10';
        for (let i = 0; i < RL_AUTH.loginLimit; i++) {
            await request(app).post('/api/auth/login')
                .set('X-Forwarded-For', ip).set('X-API-Key', `omk_live_${i.toString(16).padStart(32, '0')}`).send({});
        }
        const blocked = await request(app).post('/api/auth/login')
            .set('X-Forwarded-For', ip).set('X-API-Key', `omk_live_${'f'.repeat(32)}`).send({});
        expect(blocked.status).toBe(429);
    });

    test('일반 리미터에서 형식이 아닌 X-API-Key 는 IP 버킷으로 센다', async () => {
        const app = makeApp();
        const ip = '203.0.113.11';
        for (let i = 0; i < RL_AGENT_TASK.ipLimit; i++) {
            await request(app).post('/api/agent-tasks/x/share')
                .set('X-Forwarded-For', ip).set('X-API-Key', `not-a-key-${i}`).send({});
        }
        const blocked = await request(app).post('/api/agent-tasks/x/share')
            .set('X-Forwarded-For', ip).set('X-API-Key', 'not-a-key-last').send({});
        expect(blocked.status).toBe(429);
        // 유효 형식 키는 여전히 자기 버킷(기존 CLI 격리 보장)
        const cli = await request(app).post('/api/agent-tasks/x/share')
            .set('X-Forwarded-For', ip).set('X-API-Key', `omk_live_${'a'.repeat(32)}`).send({});
        expect(cli.status).toBe(200);
    });

    test('RSI 증거 올리기는 헤더를 바꿔도 전용 한도에서 막히고, 지침 받기는 그 한도를 나눠 쓰지 않는다', async () => {
        const app = makeApp();
        const ip = '203.0.113.12';
        const upload = (key: string) => request(app).post('/api/rsi/evidence').set('X-Forwarded-For', ip).set('X-API-Key', key).send({});
        for (let i = 0; i < RL_RSI.evidenceLimit; i++) expect((await upload(`junk-${i}`)).status).toBe(200);
        expect((await upload('junk-last')).status).toBe(429);
        expect((await request(app).get('/api/rsi/guidance').set('X-Forwarded-For', ip)).status).toBe(200);
    });
});
