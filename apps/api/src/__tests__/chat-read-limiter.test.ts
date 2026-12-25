/**
 * 채팅 읽기 한도(RL_CHAT_READ)의 액터별 예산 — 로그인 사용자는 한 경로만 읽어도 사용자 한도까지 쓰고,
 * 확인되지 않은 API 키 헤더로는 예산이 나뉘지 않는다. 채팅 전송과 따로 세는 것은 rate-limiter-message-images.test.ts 가 본다.
 */
process.env.RL_CHAT_READ_IP = '4';
process.env.RL_CHAT_READ_USER = '9';
jest.mock('../config', () => ({
    getConfig: () => ({ storageBackend: 'memory', redisUrl: '', trustedProxies: [] }),
}));

import express from 'express';
import request from 'supertest';
import { resetKeyValueStoreForTests } from '../storage';

const { chatReadLimiter } = require('../middlewares/chat-read-limiter');

/** 같은 요청을 n 번 보내 받은 상태 코드 */
async function read(n: number, headers: (i: number) => Record<string, string>, path = '/api/chat/sessions'): Promise<number[]> {
    const app = express();
    app.set('trust proxy', true);
    app.use((req, _res, next) => { const id = req.headers['x-test-user']; if (id) req.user = { id, role: req.headers['x-test-role'] ?? 'user' } as never; next(); });
    app.use('/api/chat', chatReadLimiter, (_req, res) => res.json({ ok: true }));
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await request(app).get(path).set({ 'X-Forwarded-For': '203.0.113.40', ...headers(i) })).status);
    return out;
}
const allowed = (statuses: number[]) => statuses.filter((s) => s === 200).length;

beforeEach(() => resetKeyValueStoreForTests());

test.each(['user', 'admin'])('로그인 사용자는 한 경로만 읽어도 사용자 한도까지 쓴다 — %s', async (role) => {
    const statuses = await read(12, () => ({ 'x-test-user': 'u1', 'x-test-role': role }));
    expect(allowed(statuses)).toBe(9);
    expect(statuses[9]).toBe(429);
});

test('사용자 한도는 경로를 합쳐 센다', async () => {
    const as = () => ({ 'x-test-user': 'u1' });
    expect(allowed(await read(6, as))).toBe(6);
    expect(allowed(await read(6, as, '/api/chat/folders'))).toBe(3);
});

test('익명은 IP 한도까지다', async () => {
    expect(allowed(await read(12, () => ({})))).toBe(4);
});

test('사용자 한도를 IP 한도보다 낮게 줘도 익명의 몫은 줄지 않는다', async () => {
    process.env.RL_CHAT_READ_USER = '2';
    let limiter!: express.RequestHandler;
    try { jest.isolateModules(() => { limiter = require('../middlewares/chat-read-limiter').chatReadLimiter; }); } finally { process.env.RL_CHAT_READ_USER = '9'; }
    const app = express().set('trust proxy', true).use('/api/chat', limiter, (_req, res) => { res.json({ ok: true }); });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await request(app).get('/api/chat/sessions').set('X-Forwarded-For', '203.0.113.41')).status);
    expect(allowed(statuses)).toBe(4);
});

test('형식이 맞는 API 키를 바꿔 보내도 같은 IP 한도로 센다', async () => {
    const key = (i: number) => `omk_live_${i.toString(16).padStart(32, '0')}`;
    expect(allowed(await read(6, (i) => ({ 'X-API-Key': key(i) })))).toBe(4);
    expect(allowed(await read(3, (i) => ({ Authorization: `Bearer ${key(i + 100)}` })))).toBe(0);
});
