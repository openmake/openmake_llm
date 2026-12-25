/**
 * 레이트 리미터는 살아 있는 API 키에만 제 몫을 준다 — 형식만 맞는 키를 바꿔 가며 한도를 늘리지 못한다.
 * 종전에는 형식만 봐서, 로그인하지 않은 쪽이 요청마다 지어낸 키를 실으면 매번 새 몫을 받았다.
 */
process.env.RL_GENERAL_IP = '4';
jest.mock('../config', () => ({
    getConfig: () => ({ storageBackend: 'memory', redisUrl: '', trustedProxies: [] }),
}));
const mockGetApiKeyByHash = jest.fn();
jest.mock('../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getApiKeyByHash: mockGetApiKeyByHash }) }));

import express from 'express';
import request from 'supertest';
import { hashApiKey } from '../auth/api-key-utils';
import { API_KEY_LOOKUP } from '../config/rate-limits';
import { isKnownApiKey, resetKnownApiKeysForTests } from '../middlewares/known-api-key';
import { generalLimiter } from '../middlewares/rate-limiters';
import { resetKeyValueStoreForTests } from '../storage';

const keyOf = (n: number) => `omk_live_${n.toString(16).padStart(32, '0')}`;
const LIVE = `omk_live_${'a'.repeat(32)}`;
const OTHER = `omk_live_${'b'.repeat(32)}`;
const IP = '203.0.113.70';
/** 살아 있는 키(해시) → DB 행 */
const rows = new Map<string, { expires_at?: string }>();

const app = express();
app.set('trust proxy', true);
app.use('/api', generalLimiter, (_req, res) => { res.json({ ok: true }); });

type Headers = Record<string, string>;
async function passed(n: number, headers: (i: number) => Headers, ip = IP): Promise<number> {
    let ok = 0;
    for (let i = 0; i < n; i++) if ((await request(app).get('/api/models').set({ 'X-Forwarded-For': ip, ...headers(i) })).status === 200) ok++;
    return ok;
}

beforeEach(() => {
    resetKeyValueStoreForTests();
    resetKnownApiKeysForTests();
    rows.clear();
    rows.set(hashApiKey(LIVE), {});
    rows.set(hashApiKey(OTHER), {});
    mockGetApiKeyByHash.mockReset().mockImplementation(async (hash: string) => rows.get(hash));
});
afterEach(() => jest.useRealTimers());

test.each<[string, (i: number) => Headers]>([
    ['X-API-Key', (i) => ({ 'X-API-Key': keyOf(i) })],
    ['Bearer', (i) => ({ Authorization: `Bearer ${keyOf(i)}` })],
])('지어낸 키를 요청마다 바꿔도 IP 한도까지다 — %s', async (_name, headers) => {
    expect(await passed(12, headers)).toBe(4);
    // 키를 떼고 보낸 요청도 같은 몫이다
    expect(await passed(1, () => ({}))).toBe(0);
});

test('살아 있는 키는 IP 의 몫이 다 떨어져도 제 몫을 모두 쓴다', async () => {
    expect(await passed(6, () => ({}))).toBe(4);
    expect(await passed(6, () => ({ 'X-API-Key': LIVE }))).toBe(4);
    expect(await passed(6, () => ({ Authorization: `Bearer ${OTHER}` }))).toBe(4);
});

test('같은 IP 에서 지어낸 키가 쏟아져도 이미 확인한 키의 몫은 그대로다', async () => {
    expect(await passed(1, () => ({ 'X-API-Key': LIVE }))).toBe(1);
    await passed(API_KEY_LOOKUP.UNKNOWN_PER_IP + 5, (i) => ({ 'X-API-Key': keyOf(i) }));
    expect(await passed(6, () => ({ 'X-API-Key': LIVE }))).toBe(3);
});

test('기한이 지난 키는 IP 로 센다', async () => {
    rows.set(hashApiKey(LIVE), { expires_at: '2020-01-01T00:00:00Z' });
    expect(await passed(6, () => ({}))).toBe(4);
    expect(await passed(2, () => ({ 'X-API-Key': LIVE }))).toBe(0);
});

test('같은 키는 한 번만 찾고, 한 IP 의 모르는 키는 정해진 수까지만 찾는다', async () => {
    await Promise.all(Array.from({ length: 30 }, () => isKnownApiKey(LIVE, IP)));
    expect(mockGetApiKeyByHash).toHaveBeenCalledTimes(1);

    for (let i = 0; i < API_KEY_LOOKUP.UNKNOWN_PER_IP * 3; i++) expect(await isKnownApiKey(keyOf(i), IP)).toBe(false);
    expect(mockGetApiKeyByHash).toHaveBeenCalledTimes(1 + API_KEY_LOOKUP.UNKNOWN_PER_IP);
    // 다른 IP 의 살아 있는 키는 영향을 받지 않는다
    expect(await isKnownApiKey(OTHER, '203.0.113.71')).toBe(true);
});

test('찾은 결과와 IP 별 셈은 정한 시간 뒤에 새로 한다 — 끈 키는 그때부터 IP 로 센다', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    expect(await isKnownApiKey(LIVE, IP)).toBe(true);
    for (let i = 0; i < API_KEY_LOOKUP.UNKNOWN_PER_IP; i++) await isKnownApiKey(keyOf(i), IP);
    expect(await isKnownApiKey(OTHER, IP)).toBe(false);
    rows.delete(hashApiKey(LIVE));
    expect(await isKnownApiKey(LIVE, IP)).toBe(true);
    jest.setSystemTime(Date.now() + API_KEY_LOOKUP.TTL_MS + 1);
    expect(await isKnownApiKey(LIVE, IP)).toBe(false);
    expect(await isKnownApiKey(OTHER, IP)).toBe(true);
});

test('DB 를 읽지 못하면 IP 로 세고, 그 결과를 기억하지 않는다', async () => {
    mockGetApiKeyByHash.mockRejectedValueOnce(new Error('connection refused'));
    expect(await isKnownApiKey(LIVE, IP)).toBe(false);
    expect(await isKnownApiKey(LIVE, IP)).toBe(true);
});

test('형식이 틀린 키는 찾아보지 않는다', async () => {
    expect(await isKnownApiKey('omk_live_zz', IP)).toBe(false);
    expect(mockGetApiKeyByHash).not.toHaveBeenCalled();
});
