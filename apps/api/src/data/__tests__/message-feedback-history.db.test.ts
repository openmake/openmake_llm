/**
 * 다시 연 대화의 👍/👎(시안 D10) — 실제 Postgres(2026-12-13). TEST_DATABASE_URL 이 없으면 skip 한다(일회용 컨테이너 전용).
 *  ① 이력 메시지는 답에만 피드백 키(clientMessageId)를 싣는다 — user 행의 멱등 키 · 키 없이 저장된 답은 싣지 않는다
 *  ② 요청한 사용자가 그 세션에 남긴 마지막 👍/👎 만 붙는다 — 다른 사용자 · 손님 · 다른 세션 · regenerate 는 빠진다
 *  ③ 로그인하지 않은 요청은 피드백을 묻지도 붙이지도 않는다
 */
jest.mock('../models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { getPool } from '../models/unified-database';
import { addMessage, getMessages } from '../conversation-messages';
import { attachOwnFeedback } from '../message-feedback-history';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_feedback_hist_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeOrSkip('다시 연 대화의 👍/👎 — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA},public` });
        (getPool as jest.Mock).mockReturnValue(pool);
        await pool.query(`CREATE TABLE conversation_sessions (
            id TEXT PRIMARY KEY, user_id TEXT, anon_session_id TEXT, title TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), metadata JSONB)`);
        await pool.query(`CREATE TABLE conversation_messages (
            id SERIAL PRIMARY KEY, session_id TEXT NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL, content TEXT NOT NULL, model TEXT, agent_id TEXT, thinking TEXT, reasoning_summary TEXT,
            tokens INTEGER, response_time_ms INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(), client_message_id TEXT, sources JSONB, images JSONB, search_count INTEGER, interrupted BOOLEAN NOT NULL DEFAULT FALSE)`);
        await pool.query(`CREATE UNIQUE INDEX ON conversation_messages (session_id, client_message_id, role) WHERE client_message_id IS NOT NULL`);
        // db/init/002-schema.sql 의 message_feedback 그대로
        await pool.query(`CREATE TABLE message_feedback (
            id SERIAL PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, user_id TEXT,
            signal TEXT NOT NULL CHECK (signal IN ('thumbs_up', 'thumbs_down', 'regenerate')),
            routing_metadata JSONB, created_at TIMESTAMPTZ DEFAULT NOW())`);
        await pool.query(`INSERT INTO conversation_sessions (id, user_id) VALUES ('s1', 'u1'), ('s2', 'u1')`);
        await addMessage('s1', 'user', '질문', { clientMessageId: 'req-1' });
        await addMessage('s1', 'assistant', '답 1', { clientMessageId: 'm-1' });
        await addMessage('s1', 'assistant', '답 2', { clientMessageId: 'm-2' });
        await addMessage('s1', 'assistant', '답 3', { clientMessageId: 'm-3' });
        await addMessage('s1', 'assistant', '키 없는 답', {});
        const fb = (messageId: string, sessionId: string, userId: string | null, signal: string, at: string) =>
            pool.query('INSERT INTO message_feedback (message_id, session_id, user_id, signal, created_at) VALUES ($1, $2, $3, $4, $5)',
                [messageId, sessionId, userId, signal, at]);
        await fb('m-1', 's1', 'u1', 'thumbs_up', '2026-12-13T00:00:00Z');
        await fb('m-1', 's1', 'u1', 'thumbs_down', '2026-12-13T00:01:00Z'); // 같은 답에 다시 — 늦은 것
        await fb('m-2', 's1', 'u1', 'thumbs_up', '2026-12-13T00:00:00Z');
        await fb('m-2', 's1', null, 'thumbs_down', '2026-12-13T00:05:00Z'); // 손님 — 누구 것인지 모른다
        await fb('m-3', 's1', 'u1', 'regenerate', '2026-12-13T00:00:00Z'); // 평가가 아니다
        await fb('m-3', 's1', 'u2', 'thumbs_up', '2026-12-13T00:00:00Z'); // 다른 사용자
        await fb('m-3', 's2', 'u1', 'thumbs_down', '2026-12-13T00:00:00Z'); // 다른 세션
    });

    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });

    it('① 답에만 피드백 키 — user 행 · 키 없는 답은 없다', async () => {
        const messages = await getMessages('s1');
        expect(messages.map((m) => [m.role, m.content, m.clientMessageId])).toEqual([
            ['user', '질문', undefined],
            ['assistant', '답 1', 'm-1'],
            ['assistant', '답 2', 'm-2'],
            ['assistant', '답 3', 'm-3'],
            ['assistant', '키 없는 답', undefined],
        ]);
    });

    it('② 그 사용자가 그 세션에 남긴 마지막 👍/👎 만', async () => {
        const messages = await attachOwnFeedback(await getMessages('s1'), 's1', 'u1');
        expect(messages.map((m) => [m.content, m.feedback])).toEqual([
            ['질문', undefined],
            ['답 1', 'thumbs_down'],
            ['답 2', 'thumbs_up'],
            ['답 3', undefined],
            ['키 없는 답', undefined],
        ]);
        // 다른 사용자는 자기 것만
        const other = await attachOwnFeedback(await getMessages('s1'), 's1', 'u2');
        expect(other.filter((m) => m.feedback).map((m) => [m.content, m.feedback])).toEqual([['답 3', 'thumbs_up']]);
    });

    it('③ 로그인하지 않은 요청은 붙이지 않는다', async () => {
        const messages = await getMessages('s1');
        expect(await attachOwnFeedback(messages, 's1', undefined)).toBe(messages);
    });
});
