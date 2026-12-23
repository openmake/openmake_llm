/**
 * 관리자 대화 검색 — 검색어의 LIKE 메타문자를 글자 그대로 찾는다. 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 */
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { Pool } from 'pg';

let mockPool: Pool;
jest.mock('../../data/models/unified-database', () => ({ getPool: () => mockPool }));

import { getConversations } from '../admin-conversations.controller';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const TAG = randomUUID().slice(0, 8);
const USER = `aconv-${TAG}`;
const SESSION = `aconv-s-${TAG}`;
const TEXTS = [`할인 50% 적용 ${TAG}`, `할인 500 적용 ${TAG}`, `경로 C:\\tmp ${TAG}`, `a_b ${TAG}`, `axb ${TAG}`];

async function search(query: Record<string, unknown>): Promise<string[]> {
    let body: { data?: { conversations?: { content: string }[] } } = {};
    const res = { json: (b: typeof body) => { body = b; return res; }, status: () => res } as unknown as Response;
    await getConversations({ query: { limit: '50', ...query } } as unknown as Request, res);
    return (body.data?.conversations ?? []).map((c) => c.content).filter((c) => c.includes(TAG)).sort();
}

describeOrSkip('GET /api/admin/conversations?search= (실제 Postgres)', () => {
    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 2 });
        await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [USER]);
        await mockPool.query(`INSERT INTO conversation_sessions (id, user_id, title) VALUES ($1, $2, 't')`, [SESSION, USER]);
        for (const text of TEXTS) {
            await mockPool.query(`INSERT INTO conversation_messages (session_id, role, content) VALUES ($1, 'user', $2)`, [SESSION, text]);
        }
    });

    afterAll(async () => {
        await mockPool.query('DELETE FROM users WHERE id = $1', [USER]);
        await mockPool.end();
    });

    it('% _ \\ 를 와일드카드로 해석하지 않는다', async () => {
        expect(await search({ search: `50% 적용 ${TAG}` })).toEqual([TEXTS[0]]);
        expect(await search({ search: `a_b ${TAG}` })).toEqual([TEXTS[3]]);
        expect(await search({ search: 'C:\\tmp' })).toEqual([TEXTS[2]]);
        expect(await search({ search: `%${TAG}` })).toEqual([]);
    });

    it('평범한 검색어는 종전대로 대소문자 없이 찾고, 문자열이 아닌 값은 무시한다', async () => {
        expect(await search({ search: `AXB ${TAG}` })).toEqual([TEXTS[4]]);
        expect(await search({ search: ['a', 'b'] })).toHaveLength(TEXTS.length);
    });
});
