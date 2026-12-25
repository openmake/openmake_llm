/**
 * 요청 로그는 리미터·본문 파서보다 먼저 걸린다 — 그들이 끝낸 응답(429·400)도 로그에 남아야 한다.
 * 종전엔 requestLogger 가 리미터 뒤라 `/api/chat/*`(대화 삭제 포함)의 429 와 잘못된 JSON 의 400 이
 * 운영 로그에 전혀 남지 않았다(2026-12-05 대화 삭제 실패 조사).
 */
const mockLogged: string[] = [];
const mockChatLimiter = jest.fn((req: { method: string; originalUrl: string }, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) => {
    if (req.method === 'DELETE') { res.status(429).json({ success: false }); return; }
    next();
});
jest.mock('../middlewares/index', () => {
    const pass = (_req: unknown, _res: unknown, next: () => void) => next();
    // 실제 requestLogger 와 같은 방식(finish 에서 기록)의 기록기
    const recordingLogger = (req: { method: string; originalUrl: string }, res: { statusCode: number; on: (e: string, f: () => void) => void }, next: () => void) => {
        res.on('finish', () => { mockLogged.push(`${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode}`); });
        next();
    };
    return new Proxy({}, {
        get: (_t, name) => {
            if (name === '__esModule') return false;
            if (name === 'requestLogger') return recordingLogger;
            if (name === 'chatLimiter') return mockChatLimiter;
            return pass;
        },
    });
});
// 읽기를 따로 세는 리미터는 저장소 설정이 필요하다 — 여기서는 순서만 본다
jest.mock('../middlewares/chat-read-limiter', () => ({ countChatReadsApart: (limiter: unknown) => limiter }));
jest.mock('../config', () => ({ getConfig: () => ({ trustedProxies: [] }) }));

import express from 'express';
import request from 'supertest';
import { setupParsersAndLimiting } from '../middlewares/setup';

function makeApp() {
    const app = express();
    setupParsersAndLimiting(app);
    app.use((_req, res) => res.json({ ok: true }));
    return app;
}

const flush = () => new Promise((r) => setImmediate(r));

describe('setupParsersAndLimiting — 요청 로그 위치', () => {
    beforeEach(() => { mockLogged.length = 0; mockChatLimiter.mockClear(); });

    test('리미터가 끝낸 429 도 요청 로그에 남는다', async () => {
        const r = await request(makeApp()).delete('/api/chat/sessions/s1');
        expect(r.status).toBe(429);
        expect(mockChatLimiter).toHaveBeenCalledTimes(1);
        await flush();
        expect(mockLogged).toEqual(['DELETE /api/chat/sessions/s1 429']);
    });

    test('본문 파서가 끝낸 400(잘못된 JSON)도 요청 로그에 남는다', async () => {
        const r = await request(makeApp()).post('/api/chat/sessions').set('Content-Type', 'application/json').send('{"broken"');
        expect(r.status).toBe(400);
        await flush();
        expect(mockLogged).toEqual(['POST /api/chat/sessions 400']);
    });

    test('통과한 요청은 한 번만 남는다', async () => {
        await request(makeApp()).get('/api/chat/sessions');
        await flush();
        expect(mockLogged).toEqual(['GET /api/chat/sessions 200']);
    });
});
