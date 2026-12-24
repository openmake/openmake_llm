/**
 * 답의 웹 검색 횟수(시안 D12, 228) — 실제 Postgres(2026-12-13). TEST_DATABASE_URL 이 없으면 skip 한다(일회용 컨테이너 전용).
 *  ① 228 은 두 번 돌려도 같고, 0 · 음수는 막고, rollback 하면 열이 없어지고 다시 올릴 수 있다
 *  ② addMessage 가 검색 횟수를 저장하고 이력 조회가 그 값을 searchCount 로 싣는다 — 검색이 없었던 답(NULL) · user 행은 필드가 없다
 */
jest.mock('../models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';
import { getPool } from '../models/unified-database';
import { addMessage, getMessages } from '../conversation-messages';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_search_count_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const MIGRATIONS = join(__dirname, '../../../../../db/migrations');
const UP = readFileSync(join(MIGRATIONS, '228_conversation_message_search_count.sql'), 'utf8');
const DOWN = readFileSync(join(MIGRATIONS, 'rollbacks/228_conversation_message_search_count.sql'), 'utf8');
/** 답 저장이 중단 표시(241)도 함께 넣는다 */
const UP_INTERRUPTED = readFileSync(join(MIGRATIONS, '241_conversation_message_interrupted.sql'), 'utf8');

describeOrSkip('답의 검색 횟수(228) — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;
    const hasColumn = async () => (await pool.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'conversation_messages' AND column_name = 'search_count'`, [SCHEMA],
    )).rowCount === 1;

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA},public` });
        (getPool as jest.Mock).mockReturnValue(pool);
        await pool.query(`CREATE TABLE conversation_sessions (
            id TEXT PRIMARY KEY, user_id TEXT, anon_session_id TEXT, title TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), metadata JSONB)`);
        // 228 이전 모양 그대로(156 sources · 225 images 까지)
        await pool.query(`CREATE TABLE conversation_messages (
            id SERIAL PRIMARY KEY, session_id TEXT NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL, content TEXT NOT NULL, model TEXT, agent_id TEXT, thinking TEXT, reasoning_summary TEXT,
            tokens INTEGER, response_time_ms INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(), client_message_id TEXT, sources JSONB, images JSONB)`);
        await pool.query(`CREATE UNIQUE INDEX ON conversation_messages (session_id, client_message_id, role) WHERE client_message_id IS NOT NULL`);
        await pool.query(`INSERT INTO conversation_sessions (id, user_id) VALUES ('s1', 'u1')`);
        await pool.query(UP_INTERRUPTED);
        // 228 이전에 저장된 옛 답
        await pool.query(`INSERT INTO conversation_messages (session_id, role, content, client_message_id, created_at) VALUES ('s1', 'assistant', '옛 답', 'old-1', NOW() - INTERVAL '1 hour')`);
    });

    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });

    it('① 두 번 돌려도 같고 · 0 과 음수는 막고 · rollback 뒤 다시 올릴 수 있다', async () => {
        await pool.query(UP);
        await pool.query(UP);
        expect(await hasColumn()).toBe(true);
        await expect(pool.query(`UPDATE conversation_messages SET search_count = 0`)).rejects.toThrow(/search_count_positive/);
        await expect(pool.query(`UPDATE conversation_messages SET search_count = -1`)).rejects.toThrow(/search_count_positive/);
        await pool.query(DOWN);
        await pool.query(DOWN);
        expect(await hasColumn()).toBe(false);
        await pool.query(UP);
        expect(await hasColumn()).toBe(true);
    });

    it('② 저장한 검색 횟수를 이력이 searchCount 로 싣는다 — 옛 답 · 검색 없는 답 · user 행은 필드가 없다', async () => {
        await addMessage('s1', 'user', '질문', { clientMessageId: 'req-1' });
        const saved = await addMessage('s1', 'assistant', '검색한 답', { clientMessageId: 'm-1', searchCount: 3 });
        expect(saved?.searchCount).toBe(3);
        await addMessage('s1', 'assistant', '검색 없는 답', { clientMessageId: 'm-2' });
        await addMessage('s1', 'assistant', '0 은 저장하지 않는다', { clientMessageId: 'm-3', searchCount: 0 });

        const stored = await pool.query<{ client_message_id: string; search_count: number | null }>(
            `SELECT client_message_id, search_count FROM conversation_messages ORDER BY id`);
        expect(stored.rows.map((r) => [r.client_message_id, r.search_count])).toEqual([
            ['old-1', null], ['req-1', null], ['m-1', 3], ['m-2', null], ['m-3', null],
        ]);

        const messages = await getMessages('s1');
        expect(messages.map((m) => [m.content, m.searchCount])).toEqual([
            ['옛 답', undefined], ['질문', undefined], ['검색한 답', 3], ['검색 없는 답', undefined], ['0 은 저장하지 않는다', undefined],
        ]);
        expect(messages.filter((m) => 'searchCount' in m)).toHaveLength(1);
    });
});
