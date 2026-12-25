/**
 * 레이트 리미터는 살아 있는 API 키에만 제 몫을 준다 — 형식만 맞는 키를 바꿔 가며 한도를 늘리지 못한다.
 * 종전에는 형식만 봐서, 로그인하지 않은 쪽이 요청마다 지어낸 키를 실으면 매번 새 몫을 받았다.
 */
process.env.RL_GENERAL_IP = '4';
jest.mock('../config', () => ({
    getConfig: () => ({ storageBackend: 'memory', redisUrl: '', trustedProxies: [] }),
}));
const mockGetApiKeyByHash = jest.fn();
const mockListLiveApiKeyHashes = jest.fn();
jest.mock('../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getApiKeyByHash: mockGetApiKeyByHash, listLiveApiKeyHashes: mockListLiveApiKeyHashes }) }));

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
    mockListLiveApiKeyHashes.mockReset().mockImplementation(async (limit: number) =>
        [...rows].filter(([, row]) => !row.expires_at || new Date(row.expires_at) > new Date()).map(([hash]) => hash).slice(0, limit));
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

test('캐시가 끝난 뒤에도, 지어낸 키가 IP 의 조회 몫을 채운 것이 전에 확인한 키를 IP 의 몫으로 떨어뜨리지 않는다', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'] });
    expect(await passed(1, () => ({ 'X-API-Key': LIVE }))).toBe(1);
    jest.setSystemTime(Date.now() + API_KEY_LOOKUP.TTL_MS + 1);
    resetKeyValueStoreForTests(); // 셈은 새 창에서 — 가짜 시계로 넘긴 만큼
    await passed(API_KEY_LOOKUP.UNKNOWN_PER_IP + 5, (i) => ({ 'X-API-Key': keyOf(i) }));
    expect(await passed(1, () => ({}))).toBe(0); // 이 IP 의 몫은 떨어졌다
    expect(await passed(6, () => ({ 'X-API-Key': LIVE }))).toBe(4);
});

/** 지어낸 키로 이 IP 의 조회 몫을 다 쓴다 */
const flood = async (from = 0): Promise<void> => { for (let i = 0; i < API_KEY_LOOKUP.UNKNOWN_PER_IP; i++) expect(await isKnownApiKey(keyOf(from + i), IP)).toBe(false); };

test('이 프로세스가 처음 보는 정상 키도, 지어낸 키가 먼저 IP 의 조회 몫을 채운 뒤에 제 몫을 갖는다', async () => {
    await passed(API_KEY_LOOKUP.UNKNOWN_PER_IP + 5, (i) => ({ 'X-API-Key': keyOf(i) }));
    expect(await passed(1, () => ({}))).toBe(0); // 이 IP 의 몫은 떨어졌다
    expect(await passed(6, () => ({ 'X-API-Key': LIVE }))).toBe(4);
    expect(await passed(6, () => ({ 'X-API-Key': OTHER }))).toBe(4);
});

test('살아 있는 키의 목록은 지어낸 키가 아무리 와도 정한 시간에 한 번만 읽는다', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    await Promise.all(Array.from({ length: 200 }, (_v, i) => isKnownApiKey(keyOf(i), `198.51.100.${i}`)));
    expect(mockListLiveApiKeyHashes.mock.calls).toEqual([[API_KEY_LOOKUP.MAX_ENTRIES]]);
    jest.setSystemTime(Date.now() + API_KEY_LOOKUP.TTL_MS + 1);
    await isKnownApiKey(keyOf(999), IP);
    expect(mockListLiveApiKeyHashes).toHaveBeenCalledTimes(2);
});

test('목록을 읽은 뒤 만든 키는 바로 확인하고, IP 의 조회 몫이 찼으면 다음 목록부터 제 몫을 갖는다', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    expect(await isKnownApiKey(LIVE, IP)).toBe(true);
    const [early, late] = [keyOf(0xabc), keyOf(0xdef)];
    rows.set(hashApiKey(early), {});
    expect(await isKnownApiKey(early, IP)).toBe(true);
    await flood();
    rows.set(hashApiKey(late), {});
    expect(await isKnownApiKey(late, IP)).toBe(false);
    jest.setSystemTime(Date.now() + API_KEY_LOOKUP.TTL_MS + 1);
    await flood(100);
    expect(await isKnownApiKey(late, IP)).toBe(true);
});

test('살아 있는 키가 목록보다 많아도, 목록의 키와 따로 확인한 키가 서로 밀어내지 않는다', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    const filler = Array.from({ length: API_KEY_LOOKUP.MAX_ENTRIES - 2 }, (_v, i) => `filler-${i}`);
    mockListLiveApiKeyHashes.mockImplementation(async () => [hashApiKey(LIVE), ...filler, hashApiKey(OTHER)]); // 가득 찬 목록
    const [outside, unseen] = [keyOf(0xdef), keyOf(0xabc)];
    for (const key of [outside, unseen]) rows.set(hashApiKey(key), {});
    expect(await isKnownApiKey(outside, IP)).toBe(true);
    await flood();
    expect([await isKnownApiKey(LIVE, IP), await isKnownApiKey(OTHER, IP)]).toEqual([true, true]);
    // 목록을 다시 읽어도 따로 확인한 키는 남는다
    jest.setSystemTime(Date.now() + API_KEY_LOOKUP.TTL_MS + 1);
    await flood(100);
    expect(mockListLiveApiKeyHashes).toHaveBeenCalledTimes(2);
    expect(await isKnownApiKey(outside, IP)).toBe(true);
    // 목록에도 없고 확인한 적도 없는 키만 IP 의 조회 몫을 다툰다
    expect(await isKnownApiKey(unseen, IP)).toBe(false);
});

test('목록을 읽지 못하면 한 키씩 찾고, 지어낸 키가 쏟아져도 물러섰다가 다시 읽는다', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    mockListLiveApiKeyHashes.mockRejectedValue(new Error('connection refused'));
    expect(await isKnownApiKey(LIVE, IP)).toBe(true);
    await flood();
    expect(await isKnownApiKey(OTHER, IP)).toBe(false);
    expect(mockListLiveApiKeyHashes).toHaveBeenCalledTimes(1);
    // 물러선 뒤에도 실패하면 또 물러선다
    jest.setSystemTime(Date.now() + API_KEY_LOOKUP.LIST_RETRY_MS + 1);
    await flood(100);
    expect(mockListLiveApiKeyHashes).toHaveBeenCalledTimes(2);
    // 다시 읽히면 IP 의 조회 몫이 찬 채로도 정상 키가 제 몫을 갖는다
    mockListLiveApiKeyHashes.mockResolvedValue([hashApiKey(LIVE), hashApiKey(OTHER)]);
    expect(await isKnownApiKey(OTHER, IP)).toBe(false);
    jest.setSystemTime(Date.now() + API_KEY_LOOKUP.LIST_RETRY_MS + 1);
    expect(await isKnownApiKey(OTHER, IP)).toBe(true);
    expect(mockListLiveApiKeyHashes).toHaveBeenCalledTimes(3);
});

test('전에 확인한 키라도 끄면 다시 확인할 때 빠지고, 그 뒤로는 처음 보는 키와 같다', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    expect(await isKnownApiKey(LIVE, IP)).toBe(true);
    rows.delete(hashApiKey(LIVE));
    jest.setSystemTime(Date.now() + API_KEY_LOOKUP.TTL_MS + 1);
    expect(await isKnownApiKey(LIVE, IP)).toBe(false);
    jest.setSystemTime(Date.now() + API_KEY_LOOKUP.TTL_MS + 1);
    await flood();
    mockGetApiKeyByHash.mockClear();
    expect(await isKnownApiKey(LIVE, IP)).toBe(false);
    expect(mockGetApiKeyByHash).not.toHaveBeenCalled();
});

test('정상 키가 한꺼번에 처음 와도 모두 제 몫을 갖는다', async () => {
    const live = Array.from({ length: API_KEY_LOOKUP.UNKNOWN_PER_IP * 3 }, (_v, i) => keyOf(0xfff0000 + i));
    for (const key of live) rows.set(hashApiKey(key), {});
    expect(await Promise.all(live.map((key) => isKnownApiKey(key, IP)))).toEqual(live.map(() => true));
    expect(mockGetApiKeyByHash).toHaveBeenCalledTimes(live.length);
});

test('지어낸 키를 한꺼번에 보내도 정해진 수까지만 찾고, 한 번에 도는 조회도 그 수를 넘지 않는다', async () => {
    let running = 0;
    let most = 0;
    mockGetApiKeyByHash.mockImplementation(async () => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setImmediate(resolve));
        running--;
        return undefined;
    });
    const known = await Promise.all(Array.from({ length: API_KEY_LOOKUP.UNKNOWN_PER_IP * 5 }, (_v, i) => isKnownApiKey(keyOf(i), IP)));
    expect(known).not.toContain(true);
    expect(mockGetApiKeyByHash).toHaveBeenCalledTimes(API_KEY_LOOKUP.UNKNOWN_PER_IP);
    expect(most).toBeLessThanOrEqual(API_KEY_LOOKUP.UNKNOWN_PER_IP);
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
    await flood();
    const late = keyOf(0xdef);
    rows.set(hashApiKey(late), {}); // 목록을 읽은 뒤에 만든 키 — 이 IP 의 몫이 차서 찾지 않는다
    expect(await isKnownApiKey(late, IP)).toBe(false);
    rows.delete(hashApiKey(LIVE));
    expect(await isKnownApiKey(LIVE, IP)).toBe(true);
    jest.setSystemTime(Date.now() + API_KEY_LOOKUP.TTL_MS + 1);
    expect(await isKnownApiKey(LIVE, IP)).toBe(false);
    expect(await isKnownApiKey(late, IP)).toBe(true);
});

test('DB 를 읽지 못하면 IP 로 세고, 그 결과를 기억하지 않는다', async () => {
    mockGetApiKeyByHash.mockRejectedValueOnce(new Error('connection refused'));
    expect(await isKnownApiKey(LIVE, IP)).toBe(false);
    expect(await isKnownApiKey(LIVE, IP)).toBe(true);
});

test('DB 장애는 모르는 키의 몫을 쓰지 않고, 기다리던 요청도 줄 세우지 않는다', async () => {
    mockGetApiKeyByHash.mockRejectedValue(new Error('connection refused'));
    const many = Array.from({ length: API_KEY_LOOKUP.UNKNOWN_PER_IP * 3 }, (_v, i) => isKnownApiKey(keyOf(i), IP));
    expect(await Promise.all(many)).not.toContain(true);
    expect(mockGetApiKeyByHash).toHaveBeenCalledTimes(API_KEY_LOOKUP.UNKNOWN_PER_IP);
    mockGetApiKeyByHash.mockReset().mockImplementation(async (hash: string) => rows.get(hash));
    expect(await isKnownApiKey(LIVE, IP)).toBe(true);
});

test('DB 가 아직 준비되지 않아 바로 던져도 요청은 IP 로 세어 지나간다', async () => {
    mockGetApiKeyByHash.mockImplementationOnce(() => { throw new Error('not initialized'); });
    expect(await passed(1, () => ({ 'X-API-Key': LIVE }))).toBe(1);
    expect(await isKnownApiKey(LIVE, IP)).toBe(true);
});

test('형식이 틀린 키는 찾아보지 않는다', async () => {
    expect(await isKnownApiKey('omk_live_zz', IP)).toBe(false);
    expect(mockGetApiKeyByHash).not.toHaveBeenCalled();
});
