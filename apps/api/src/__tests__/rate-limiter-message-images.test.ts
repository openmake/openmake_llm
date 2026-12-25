/**
 * 메시지 첨부 이미지 받기(225)의 레이트 리밋 — 다시 연 대화의 썸네일 묶음 요청이 채팅 예산(RL_CHAT)을 먹지 않고
 * 전용 예산(RL_MESSAGE_IMAGES)으로 센다. 채팅 리미터는 같은 `/api/chat` 접두에 걸려 있다(middlewares/setup).
 */
jest.mock('../config', () => ({
    getConfig: () => ({ storageBackend: 'memory', redisUrl: '', trustedProxies: [] }),
}));

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import express from 'express';
import request from 'supertest';
import { resetKeyValueStoreForTests } from '../storage';
import { RL_CHAT, RL_CHAT_READ, RL_MESSAGE_IMAGES } from '../config/rate-limits';

const { chatLimiter } = require('../middlewares/rate-limiters');
const { messageImageLimiter, skipMessageImageReads } = require('../middlewares/message-image-limiter');
const { countChatReadsApart } = require('../middlewares/chat-read-limiter');
const { countSessionClaimsApart } = require('../middlewares/session-claim-limiter');

const IMAGE = '/api/chat/sessions/s-1/messages/7/images/0';

function makeApp() {
    const app = express();
    app.set('trust proxy', true);
    app.use('/api/chat', skipMessageImageReads(countChatReadsApart(countSessionClaimsApart(chatLimiter))));
    app.get('/api/chat/sessions/:sid/messages/:mid/images/:n', messageImageLimiter, (_req, res) => res.json({ ok: true }));
    app.get('/api/chat/sessions', (_req, res) => res.json({ ok: true }));
    app.post('/api/chat', (_req, res) => res.json({ ok: true }));
    return app;
}

describe('메시지 첨부 이미지 레이트 리밋(225)', () => {
    beforeEach(() => resetKeyValueStoreForTests());

    test('채팅 예산보다 많은 이미지 요청을 해도 채팅은 막히지 않는다', async () => {
        const app = makeApp();
        const ip = '203.0.113.31';
        const n = Math.min(RL_CHAT.ipLimit + 5, RL_MESSAGE_IMAGES.ipLimit);
        for (let i = 0; i < n; i++) {
            expect((await request(app).get(IMAGE.replace(/0$/, String(i % 20))).set('X-Forwarded-For', ip)).status).toBe(200);
        }
        expect((await request(app).post('/api/chat').set('X-Forwarded-For', ip).send({})).status).toBe(200);
    });

    test('이미지 요청은 전용 예산으로 센다 — 넘으면 429, 채팅 예산을 다 써도 이미지는 받는다', async () => {
        const app = makeApp();
        const ip = '203.0.113.32';
        for (let i = 0; i < RL_CHAT.ipLimit + 2; i++) await request(app).post('/api/chat').set('X-Forwarded-For', ip).send({});
        expect((await request(app).post('/api/chat').set('X-Forwarded-For', ip).send({})).status).toBe(429);
        expect((await request(app).get(IMAGE).set('X-Forwarded-For', ip)).status).toBe(200);

        const other = '203.0.113.33';
        for (let i = 0; i < RL_MESSAGE_IMAGES.ipLimit; i++) await request(app).get(IMAGE).set('X-Forwarded-For', other);
        expect((await request(app).get(IMAGE).set('X-Forwarded-For', other)).status).toBe(429);
    });

    test('형식이 맞는 API 키를 바꿔 보내도 같은 IP 한도로 센다', async () => {
        const app = makeApp();
        const ip = '203.0.113.38';
        for (let i = 0; i < RL_MESSAGE_IMAGES.ipLimit; i++) await request(app).get(IMAGE).set({ 'X-Forwarded-For': ip, 'X-API-Key': `omk_live_${i.toString(16).padStart(32, '0')}` });
        expect((await request(app).get(IMAGE).set({ 'X-Forwarded-For': ip, 'X-API-Key': `omk_live_${'f'.repeat(32)}` })).status).toBe(429);
    });

    test('앱 미들웨어 설정이 채팅 리미터를 이 앞단으로 감싼다', () => {
        const src = readFileSync(path.join(__dirname, '../middlewares/setup.ts'), 'utf8');
        expect(src).toContain("app.use('/api/chat', skipMessageImageReads(countChatReadsApart(countSessionClaimsApart(chatLimiter))));");
        expect(src).not.toContain("app.use('/api/chat', chatLimiter);");
        const route = readFileSync(path.join(__dirname, '../routes/chat-message-images.routes.ts'), 'utf8');
        expect(route).toMatch(/\.get\('\/:sessionId\/messages\/:messageId\/images\/:index', messageImageLimiter,/);
    });

    test('쿼리가 붙어도 이미지 받기로 보고, 꼬리가 다른 경로·POST 는 채팅 예산으로 센다', async () => {
        const app = makeApp();
        app.post('/api/chat/sessions/:sid/messages/:mid/images/:n', (_req, res) => res.json({ ok: true }));
        const ip = '203.0.113.35';
        for (let i = 0; i < RL_CHAT.ipLimit + 2; i++) await request(app).post(IMAGE).set('X-Forwarded-For', ip).send({});
        expect((await request(app).post('/api/chat').set('X-Forwarded-For', ip).send({})).status).toBe(429);
        expect((await request(app).get(`${IMAGE}?anonSessionId=a`).set('X-Forwarded-For', ip)).status).toBe(200);
    });

    test('대화 목록을 채팅 예산보다 많이 읽어도 전송은 막히지 않는다', async () => {
        const app = makeApp();
        const ip = '203.0.113.34';
        for (let i = 0; i < RL_CHAT.ipLimit + 2; i++) {
            expect((await request(app).get('/api/chat/sessions').set('X-Forwarded-For', ip)).status).toBe(200);
            expect((await request(app).head('/api/chat/sessions').set('X-Forwarded-For', ip)).status).toBe(200);
        }
        expect((await request(app).post('/api/chat').set('X-Forwarded-For', ip).send({})).status).toBe(200);
    });

    test('읽기에도 한도가 있고, 전송을 다 써도 목록은 읽는다', async () => {
        const app = makeApp();
        const ip = '203.0.113.36';
        for (let i = 0; i < RL_CHAT.ipLimit + 2; i++) await request(app).post('/api/chat').set('X-Forwarded-For', ip).send({});
        expect((await request(app).post('/api/chat').set('X-Forwarded-For', ip).send({})).status).toBe(429);
        for (let i = 0; i < RL_CHAT_READ.ipLimit; i++) {
            expect((await request(app).get('/api/chat/sessions').set('X-Forwarded-For', ip)).status).toBe(200);
        }
        expect((await request(app).get('/api/chat/sessions').set('X-Forwarded-For', ip)).status).toBe(429);
    });

    test('이름 바꾸기·삭제 같은 쓰기는 종전대로 전송과 함께 센다', async () => {
        const app = makeApp();
        app.delete('/api/chat/sessions/:sid', (_req, res) => res.json({ ok: true }));
        const ip = '203.0.113.37';
        for (let i = 0; i < RL_CHAT.ipLimit + 2; i++) await request(app).delete('/api/chat/sessions/s-1').set('X-Forwarded-For', ip);
        expect((await request(app).post('/api/chat').set('X-Forwarded-For', ip).send({})).status).toBe(429);
    });
});
