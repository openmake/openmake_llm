/**
 * 기록 화면 머리 총계(H3)·다시 연 대화의 답 소요 시간(D11) — 실제 Postgres(2026-12-13).
 * TEST_DATABASE_URL 이 없으면 skip 한다(로컬 본 DB·운영에 붙지 않는다 — 일회용 컨테이너 전용).
 * 일회용 스키마에 필요한 표만 만들어 search_path 앞에 두고 끝나면 지운다.
 *
 *  ① 총계는 목록과 같은 규칙으로 센다 — 메시지 없는 세션 껍데기는 빼고, 남의 행은 세지 않는다
 *  ② 저장한 response_time_ms 가 이력 조회(getMessages)의 responseTimeMs 로 나온다 — 0·없음은 필드 없음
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
import { createSession } from '../conversation-sessions';
import { getHistorySummary } from '../history-summary';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_history_summary_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeOrSkip('기록 총계 · 답 소요 시간 — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;

    async function user(id: string) {
        await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x') ON CONFLICT (id) DO NOTHING`, [id]);
    }

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        await admin.query(`CREATE TABLE ${SCHEMA}.users (
            id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, email TEXT,
            role TEXT DEFAULT 'user', created_at TIMESTAMPTZ DEFAULT NOW())`);
        await admin.query(`CREATE TABLE ${SCHEMA}.conversation_sessions (
            id TEXT PRIMARY KEY, user_id TEXT REFERENCES ${SCHEMA}.users(id) ON DELETE CASCADE, anon_session_id TEXT, title TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), metadata JSONB, version INTEGER NOT NULL DEFAULT 1,
            folder_id TEXT, tags TEXT[] NOT NULL DEFAULT '{}')`);
        await admin.query(`CREATE TABLE ${SCHEMA}.conversation_messages (
            id SERIAL PRIMARY KEY, session_id TEXT NOT NULL REFERENCES ${SCHEMA}.conversation_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')), content TEXT NOT NULL, model TEXT, agent_id TEXT,
            thinking TEXT, reasoning_summary TEXT, tokens INTEGER, response_time_ms INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(),
            client_message_id TEXT, sources JSONB, images JSONB, search_count INTEGER, interrupted BOOLEAN NOT NULL DEFAULT FALSE)`); // 228 — 답 저장이 검색 횟수를 함께 넣는다
        await admin.query(`CREATE UNIQUE INDEX ON ${SCHEMA}.conversation_messages (session_id, client_message_id, role) WHERE client_message_id IS NOT NULL`);
        await admin.query(`CREATE TABLE ${SCHEMA}.agent_tasks (
            id TEXT PRIMARY KEY, user_id TEXT REFERENCES ${SCHEMA}.users(id) ON DELETE CASCADE, goal TEXT NOT NULL,
            status TEXT DEFAULT 'pending', created_at TIMESTAMPTZ DEFAULT NOW())`);
        await admin.query(`CREATE TABLE ${SCHEMA}.conversation_folders (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES ${SCHEMA}.users(id) ON DELETE CASCADE, name TEXT NOT NULL,
            position INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);

        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA},public` });
        (getPool as jest.Mock).mockReturnValue(pool);
    });

    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });

    it('① 총계 — 메시지 있는 내 대화 · 내 작업 · 내 폴더만 센다', async () => {
        await user('u-sum');
        await user('u-other');
        // 메시지 있는 대화 2 + 껍데기 1(세지 않음)
        for (let i = 0; i < 2; i++) {
            const s = await createSession('u-sum', `대화 ${i}`);
            await addMessage(s.id, 'user', '질문', {});
        }
        await createSession('u-sum', '빈 대화');
        // 남의 대화(세지 않음)
        const other = await createSession('u-other', '남의 대화');
        await addMessage(other.id, 'user', '질문', {});
        for (const [id, owner] of [['t1', 'u-sum'], ['t2', 'u-sum'], ['t3', 'u-sum'], ['t4', 'u-other']]) {
            await pool.query(`INSERT INTO agent_tasks (id, user_id, goal) VALUES ($1, $2, '목표')`, [id, owner]);
        }
        await pool.query(`INSERT INTO conversation_folders (id, user_id, name) VALUES ('f1', 'u-sum', '업무'), ('f2', 'u-other', '남')`);

        await expect(getHistorySummary('u-sum')).resolves.toEqual({ conversations: 2, agentTasks: 3, folders: 1 });
        await expect(getHistorySummary('nobody')).resolves.toEqual({ conversations: 0, agentTasks: 0, folders: 0 });
    });

    it('② 저장한 답 소요 시간이 이력 조회에 responseTimeMs 로 나온다(없으면 필드 없음)', async () => {
        await user('u-time');
        const s = await createSession('u-time', '시간');
        await addMessage(s.id, 'user', '질문', {});
        await addMessage(s.id, 'assistant', '답', { model: 'local-llm:m1', responseTime: 9200 });
        await addMessage(s.id, 'assistant', '시간 없는 답', { model: 'local-llm:m1' });
        const messages = await getMessages(s.id);
        expect(messages.map((m) => m.responseTimeMs)).toEqual([undefined, 9200, undefined]);
        expect('responseTimeMs' in messages[0]).toBe(false);
        expect('responseTimeMs' in messages[2]).toBe(false);
    });
});
