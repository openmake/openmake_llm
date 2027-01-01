/** 숫자 키를 한 번에 움직이고 견줘 바꾸는 계약 — 메모리와 Redis(TEST_REDIS_URL 이 있을 때)가 같다. */
import { randomUUID } from 'node:crypto';
import { MemoryStore } from '../memory-store';
import { RedisStore } from '../redis-store';
import type { KeyValueStore } from '../types';

const url = process.env.TEST_REDIS_URL;
const TTL = 60_000;

describe.each([['memory', true], ['redis', Boolean(url)]])('%s', (name, available) => {
    if (!available) { it.skip('저장소 없음', () => undefined); return; }
    let store: KeyValueStore;
    let close: () => Promise<void> = async () => undefined;
    let a: string, b: string;
    beforeAll(() => {
        if (name === 'memory') { store = new MemoryStore(); return; }
        const redis = new RedisStore(url as string);
        store = redis; close = () => redis.close();
    });
    beforeEach(() => { a = `test:${randomUUID()}`; b = `test:${randomUUID()}`; });
    afterEach(async () => { await store.del(a); await store.del(b); });
    afterAll(() => close());

    it('여러 키를 준 차례대로 올리고 만료를 건다', async () => {
        expect(await store.incrByMany([{ key: a, amount: 5, ttlMs: TTL }, { key: b, amount: -2, ttlMs: TTL }])).toEqual([5, -2]);
        expect(await store.incrByMany([{ key: a, amount: 1, ttlMs: 20 }])).toEqual([6]);
        expect(await store.incrByMany([])).toEqual([]);
        expect(await store.getNumbers([a, b, `${a}:none`])).toEqual([6, -2, 0]);
        await new Promise((resolve) => { setTimeout(resolve, 60); });
        expect(await store.getNumbers([a, b])).toEqual([0, -2]);
    });

    it('함께 움직이는 두 키는 언제 읽어도 차이가 같다', async () => {
        const writes = Array.from({ length: 50 }, (_, i) => store.incrByMany([{ key: a, amount: i, ttlMs: TTL }, { key: b, amount: i, ttlMs: TTL }]));
        const reads = await Promise.all(Array.from({ length: 50 }, () => store.getNumbers([a, b])));
        await Promise.all(writes);
        for (const [x, y] of reads) expect(x).toBe(y);
        expect(await store.getNumbers([a, b])).toEqual([1225, 1225]);
    });

    it('잰 값 그대로일 때만 바꾼다 — 없는 키는 0, 동시에 여럿이면 하나만', async () => {
        expect(await store.compareAndSet(a, 1, 9, TTL)).toBe(false);
        expect(await store.getNumbers([a])).toEqual([0]);
        const won = await Promise.all([store.compareAndSet(a, 0, 7, TTL), store.compareAndSet(a, 0, 7, TTL)]);
        expect(won.filter(Boolean)).toHaveLength(1);
        expect(await store.incrBy(a, 1)).toBe(8);
        expect(await store.compareAndSet(a, 7, 1, TTL)).toBe(false);
        expect(await store.compareAndSet(a, 8, 3, 20)).toBe(true);
        expect(await store.get(a)).toBe(3);
        await new Promise((resolve) => { setTimeout(resolve, 60); });
        expect(await store.get(a)).toBeNull();
    });
});
