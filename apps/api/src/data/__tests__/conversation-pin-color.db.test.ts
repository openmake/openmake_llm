/**
 * 폴더 색 · 대화 고정(227) — 실제 Postgres(2026-12-13). TEST_DATABASE_URL 이 없으면 skip 한다(일회용 컨테이너 전용).
 * 157 모양의 표를 일회용 스키마에 만들고 227 파일(과 롤백 파일)을 그대로 돌린 뒤 데이터 함수를 부른다.
 *
 *  ① 마이그레이션은 두 번 돌려도 같고, 소문자 이름이 아닌 색(16진수)은 DB 도 거절한다. 롤백 뒤 다시 돌릴 수 있다
 *  ② 폴더 색 — 만들 때 · 고칠 때(그대로 / 바꾸기 / null 로 지우기). 목록에 없는 저장값은 색 없음(null)으로 내려 준다
 *  ③ 고정 — 상한 · 다시 고정해도 시각 그대로 · 풀기 · 남의 세션은 못 바꾼다 · updated_at 은 그대로
 *  ④ 목록 — 오래된 고정 대화도 LIMIT 안에 들고, 응답 순서는 최신순 그대로다
 *  ⑤ 세션 상한 축출 — 고정한 대화는 고정하지 않은 대화를 다 지운 뒤에야 지운다
 */
jest.mock('../models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
// 세션 상한(축출)을 작게 — 실제 값은 config(getConfig().maxConversationSessions)
jest.mock('../../config/env', () => {
    const actual = jest.requireActual('../../config/env');
    return { ...actual, getConfig: () => ({ ...actual.getConfig(), maxConversationSessions: 3 }) };
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { getPool } from '../models/unified-database';
import { addMessage } from '../conversation-messages';
import { createSession, getSessionsByUserId } from '../conversation-sessions';
import { setSessionPinned, SessionPinLimitError } from '../conversation-session-pin';
import { createFolder, listFolders, updateFolder } from '../conversation-folders';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_pin_color_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/227_conversation_folder_color_session_pin.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/227_conversation_folder_color_session_pin.sql'), 'utf8');

describeOrSkip('폴더 색 · 대화 고정(227) — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;

    const columns = async () => (await pool.query<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = $1 AND column_name IN ('color', 'pinned_at') ORDER BY table_name`, [SCHEMA])).rows;

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA},public` });
        (getPool as jest.Mock).mockReturnValue(pool);
        await pool.query(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL)`);
        await pool.query(`CREATE TABLE conversation_sessions (
            id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, anon_session_id TEXT, title TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), metadata JSONB, version INTEGER NOT NULL DEFAULT 1)`);
        await pool.query(`CREATE TABLE conversation_messages (
            id SERIAL PRIMARY KEY, session_id TEXT NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL, content TEXT NOT NULL, model TEXT, agent_id TEXT, thinking TEXT, reasoning_summary TEXT,
            tokens INTEGER, response_time_ms INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(), client_message_id TEXT, sources JSONB, images JSONB, search_count INTEGER, interrupted BOOLEAN NOT NULL DEFAULT FALSE)`);
        await pool.query(`CREATE UNIQUE INDEX ON conversation_messages (session_id, client_message_id, role) WHERE client_message_id IS NOT NULL`);
        // 157 그대로
        await pool.query(readFileSync(resolve(DB_DIR, 'migrations/157_conversation_folders_tags.sql'), 'utf8'));
        for (const id of ['u-a', 'u-b']) await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')`, [id]);
    });

    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });

    it('① 두 번 돌려도 같고, 16진수 색은 DB 도 거절한다 · 롤백 뒤 다시 돌린다', async () => {
        await pool.query(migration);
        await pool.query(migration);
        expect(await columns()).toEqual([
            { table_name: 'conversation_folders', column_name: 'color' },
            { table_name: 'conversation_sessions', column_name: 'pinned_at' },
        ]);
        await expect(pool.query(`INSERT INTO conversation_folders (id, user_id, name, color) VALUES ('hx', 'u-a', 'hex', '#5b84ff')`))
            .rejects.toThrow(/conversation_folders_color_name/);
        await pool.query(rollback);
        await pool.query(rollback);
        expect(await columns()).toEqual([]);
        await pool.query(migration);
        expect((await columns()).length).toBe(2);
    });

    it('② 폴더 색 — 만들기 · 그대로 · 바꾸기 · 지우기, 모르는 저장값은 null', async () => {
        const f = await createFolder('u-a', '업무', 'green');
        expect(f.color).toBe('green');
        expect((await updateFolder('u-a', f.id, { name: '업무 2' }))?.color).toBe('green');
        expect((await updateFolder('u-a', f.id, { color: 'purple' }))?.color).toBe('purple');
        expect((await updateFolder('u-a', f.id, { color: null }))?.color).toBeNull();
        // 남의 폴더는 바꾸지 못한다
        expect(await updateFolder('u-b', f.id, { color: 'blue' })).toBeNull();
        // 옛 이름 · 손으로 넣은 값(소문자 이름 모양이라 DB 는 받는다) → 응답은 색 없음
        await pool.query(`UPDATE conversation_folders SET color = 'navy' WHERE id = $1`, [f.id]);
        expect((await listFolders('u-a')).find((x) => x.id === f.id)?.color).toBeNull();
        expect((await createFolder('u-a', '색 없음')).color).toBeNull();
    });

    async function chat(userId: string, title: string, at: string) {
        const s = await createSession(userId, title);
        await addMessage(s.id, 'user', '질문', {});
        await pool.query('UPDATE conversation_sessions SET updated_at = $2 WHERE id = $1', [s.id, at]);
        return s.id;
    }

    it('③ 고정 — 상한 · 다시 고정해도 시각 그대로 · 풀기 · 남의 세션 · updated_at 그대로', async () => {
        const a = await chat('u-b', 'A', '2026-12-01T00:00:00Z');
        const b = await chat('u-b', 'B', '2026-12-02T00:00:00Z');
        const c = await chat('u-b', 'C', '2026-12-03T00:00:00Z');
        const first = await setSessionPinned(a, 'u-b', true, 2);
        expect(typeof first).toBe('string');
        expect(await setSessionPinned(a, 'u-b', true, 2)).toBe(first); // 다시 고정 — 시각 그대로, 상한도 세지 않는다
        await setSessionPinned(b, 'u-b', true, 2);
        await expect(setSessionPinned(c, 'u-b', true, 2)).rejects.toBeInstanceOf(SessionPinLimitError);
        expect(await setSessionPinned(a, 'u-b', false, 2)).toBeNull();
        expect(typeof (await setSessionPinned(c, 'u-b', true, 2))).toBe('string'); // 하나 풀면 다시 된다
        // 남의 세션 · 없는 세션은 undefined(아무것도 바꾸지 않는다)
        expect(await setSessionPinned(a, 'u-a', true, 2)).toBeUndefined();
        expect(await setSessionPinned('missing', 'u-b', true, 2)).toBeUndefined();
        const row = (await pool.query('SELECT updated_at FROM conversation_sessions WHERE id = $1', [c])).rows[0];
        expect(new Date(row.updated_at).toISOString()).toBe('2026-12-03T00:00:00.000Z');
    });

    it('④ 목록 — 오래된 고정 대화도 LIMIT 안에 들고, 순서는 최신순 그대로', async () => {
        // 세션 상한(3) 안에서 — 고정 1 + 최근 2, 목록은 2개만 받는다
        const old = await chat('u-a', '오래된 고정', '2026-01-01T00:00:00Z');
        await setSessionPinned(old, 'u-a', true, 5);
        const recent1 = await chat('u-a', '최근 1', '2026-12-01T00:00:00Z');
        const recent2 = await chat('u-a', '최근 2', '2026-12-02T00:00:00Z');
        const rows = await getSessionsByUserId('u-a', 2);
        expect(rows.map((s) => s.id)).toEqual([recent2, old]);
        expect(rows.find((s) => s.id === old)?.pinnedAt).toEqual(expect.any(String));
        expect(rows.find((s) => s.id === recent2)?.pinnedAt).toBeNull();
        // 고정을 풀면 종전처럼 최신 2개
        await setSessionPinned(old, 'u-a', false, 5);
        expect((await getSessionsByUserId('u-a', 2)).map((s) => s.id)).toEqual([recent2, recent1]);
    });

    it('⑤ 세션 상한 축출 — 고정한 대화는 가장 오래돼도 남는다', async () => {
        await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ('u-c', 'u-c', 'x')`);
        const keep = await chat('u-c', '고정', '2025-01-01T00:00:00Z');
        await setSessionPinned(keep, 'u-c', true, 5);
        const plain = await chat('u-c', '일반 1', '2025-06-01T00:00:00Z');
        await chat('u-c', '일반 2', '2026-01-01T00:00:00Z');
        // 넷째 세션을 만들면 상한(3)을 넘어 하나를 지운다 — 고정이 가장 오래됐지만 고정하지 않은 가장 오래된 것이 지워진다
        await chat('u-c', '일반 3', '2026-02-01T00:00:00Z');
        const left = (await pool.query<{ id: string }>('SELECT id FROM conversation_sessions WHERE user_id = $1', ['u-c'])).rows.map((r) => r.id);
        expect(left).toContain(keep);
        expect(left).not.toContain(plain);
    });
});
