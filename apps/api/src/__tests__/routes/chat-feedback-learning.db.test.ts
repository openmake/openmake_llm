/**
 * 채팅 반응 → 에이전트 학습(F2) — 실제 Postgres. TEST_DATABASE_URL 이 없으면 skip 한다(일회용 컨테이너 전용).
 * 누른 사람의 대화에 있는 답만 학습에 들어가고, 아닌 때도 응답은 같다(그 번호의 답이 있는지 알려 주지 않는다).
 */
jest.mock('../../data/models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../auth', () => {
    const pass = (req: Request & { user?: object }, _res: Response, next: NextFunction) => {
        const id = req.header('x-test-user');
        if (id) req.user = { userId: id, id, role: 'user' } as never;
        next();
    };
    return { optionalAuth: pass, requireAuth: pass, requireAdmin: pass };
});

import { randomUUID } from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import { addMessage } from '../../data/conversation-messages';
import { getPool } from '../../data/models/unified-database';
import router from '../../routes/chat-feedback.routes';
import { errorHandler } from '../../utils/error-handler';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_feedback_learn_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

const app = express();
app.use(express.json());
app.use('/api/chat/feedback', router);
app.use(errorHandler);

describeOrSkip('채팅 반응 → 에이전트 학습 — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA}` });
        (getPool as jest.Mock).mockReturnValue(pool);
        await pool.query(`
            CREATE TABLE conversation_sessions (id TEXT PRIMARY KEY, user_id TEXT, anon_session_id TEXT, updated_at TIMESTAMPTZ);
            CREATE TABLE conversation_messages (
                id SERIAL PRIMARY KEY, session_id TEXT NOT NULL REFERENCES conversation_sessions(id), role TEXT NOT NULL, content TEXT NOT NULL, model TEXT,
                agent_id TEXT, thinking TEXT, tokens INTEGER, response_time_ms INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(), client_message_id TEXT,
                sources JSONB, search_count INTEGER, interrupted BOOLEAN NOT NULL DEFAULT FALSE);
            CREATE UNIQUE INDEX ON conversation_messages (session_id, client_message_id, role) WHERE client_message_id IS NOT NULL;
            CREATE TABLE message_feedback (
                id SERIAL PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES conversation_sessions(id), user_id TEXT, signal TEXT NOT NULL,
                routing_metadata JSONB, created_at TIMESTAMPTZ DEFAULT NOW());
            CREATE TABLE agent_feedback (
                id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, user_id TEXT, rating INTEGER NOT NULL, comment TEXT, query TEXT, response TEXT, tags JSONB,
                created_at TIMESTAMPTZ DEFAULT NOW());
            INSERT INTO conversation_sessions (id, user_id, anon_session_id) VALUES ('mine', 'u1', NULL), ('theirs', 'u2', NULL), ('guest', NULL, 'anon-1')`);
        for (const id of ['mine', 'theirs', 'guest']) {
            await addMessage(id, 'user', `${id} 앞 질문`);
            await addMessage(id, 'assistant', `${id} 앞 답`, { agentId: 'writer', clientMessageId: `${id}-0` });
            await addMessage(id, 'user', `${id} 질문`);
            await addMessage(id, 'assistant', `${id} 답`, { agentId: 'writer', clientMessageId: `${id}-1` });
        }
    });

    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });

    beforeEach(() => pool.query('TRUNCATE agent_feedback, message_feedback'));

    const press = async (user: string | null, messageId: string, sessionId: string, signal = 'thumbs_down') => {
        const req = request(app).post('/api/chat/feedback');
        const res = await (user ? req.set('x-test-user', user) : req).send({ messageId, sessionId, signal });
        return { status: res.status, data: res.body.data };
    };
    /** 학습은 응답 뒤에 이어진다 — 모두 끝났을 만큼 기다린 뒤 읽는다 */
    const learned = async (count: number) => {
        const read = async () => (await pool.query('SELECT agent_id, user_id, rating, query, response FROM agent_feedback ORDER BY rating')).rows;
        for (let i = 0; i < 100 && (await read()).length < count; i++) await new Promise((r) => setTimeout(r, 20));
        await new Promise((r) => setTimeout(r, 200));
        return read();
    };
    const RECORDED = { status: 200, data: { recorded: true } };

    it('제 답에 누르면 그 질문과 답이 제 평가로 들어간다', async () => {
        expect(await press('u1', 'mine-1', 'mine')).toEqual(RECORDED);
        expect(await press('u1', 'mine-0', 'mine', 'thumbs_up')).toEqual(RECORDED);
        expect(await learned(2)).toEqual([
            { agent_id: 'writer', user_id: 'u1', rating: 1, query: 'mine 질문', response: 'mine 답' },
            { agent_id: 'writer', user_id: 'u1', rating: 5, query: 'mine 앞 질문', response: 'mine 앞 답' },
        ]);
    });

    it('남의 답과 방문자의 반응은 들어가지 않고, 응답은 없는 번호와도 같다', async () => {
        for (const [user, messageId, sessionId] of [
            ['u1', 'theirs-1', 'theirs'],
            // 제 대화의 번호를 함께 보내도 답의 주인으로 가른다
            ['u1', 'theirs-1', 'mine'],
            ['u1', 'guest-1', 'guest'],
            ['u1', 'no-such-answer', 'mine'],
            [null, 'mine-1', 'mine'],
            [null, 'guest-1', 'guest'],
        ] as const) {
            expect(await press(user, messageId, sessionId)).toEqual(RECORDED);
        }
        expect(await learned(1)).toEqual([]);
        // 신호 자체는 전처럼 남는다
        expect((await pool.query('SELECT 1 FROM message_feedback')).rowCount).toBe(6);
    });
});
