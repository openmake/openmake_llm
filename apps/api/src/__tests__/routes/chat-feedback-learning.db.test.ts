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
import { getAgentLearningSystem } from '../../agents/learning';
import { getPool } from '../../data/models/unified-database';
import router from '../../routes/chat-feedback.routes';
import rsiRouter from '../../routes/rsi.routes';
import { errorHandler } from '../../utils/error-handler';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_feedback_learn_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

const app = express();
app.use(express.json());
app.use('/api/chat/feedback', router);
app.use('/api/rsi', rsiRouter);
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
            CREATE TABLE rsi_collection_prefs (LIKE public.rsi_collection_prefs INCLUDING ALL);
            CREATE TABLE rsi_evidence (LIKE public.rsi_evidence INCLUDING DEFAULTS);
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

    beforeEach(async () => {
        await pool.query('TRUNCATE agent_feedback, message_feedback, rsi_collection_prefs');
        for (const user of ['u1', 'u2']) getAgentLearningSystem().forgetUser(user);
    });

    const press = async (user: string | null, messageId: string, sessionId: string, signal = 'thumbs_down', routingMetadata?: object) => {
        const req = request(app).post('/api/chat/feedback');
        const res = await (user ? req.set('x-test-user', user) : req).send({ messageId, sessionId, signal, routingMetadata });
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

    describe('개선용 신호 수집', () => {
        const prefs = (collecting: boolean) => pool.query('INSERT INTO rsi_collection_prefs (user_id, collecting) VALUES ($1, $2)', ['u1', collecting]);
        const reactions = async () => (await pool.query('SELECT signal, routing_metadata FROM message_feedback')).rows;
        const remembered = () => getAgentLearningSystem().getFeedbacks('writer').filter((f) => f.userId === 'u1');

        it('끈 사용자의 질문과 답은 저장하지도 메모리에 두지도 않는다 — 누른 반응만 처리 정보 없이 남는다', async () => {
            await prefs(false);
            expect(await press('u1', 'mine-1', 'mine', 'thumbs_down', { model: 'm' })).toEqual(RECORDED);
            expect(await learned(1)).toEqual([]);
            expect(remembered()).toEqual([]);
            expect(await reactions()).toEqual([{ signal: 'thumbs_down', routing_metadata: null }]);
        });

        it('켜 둔 사용자는 전처럼 남는다', async () => {
            await prefs(true);
            await press('u1', 'mine-1', 'mine', 'thumbs_down', { model: 'm' });
            expect(await learned(1)).toHaveLength(1);
            expect(remembered()).toHaveLength(1);
            expect(await reactions()).toEqual([{ signal: 'thumbs_down', routing_metadata: { model: 'm' } }]);
        });

        describe('끄는 순간에 겹친 것', () => {
            const learning = getAgentLearningSystem();
            const store = (userId: string) => learning.collectFeedback({ agentId: 'writer', userId, rating: 1, query: '질문', response: '답' });
            const turnOff = async () => { expect((await request(app).put('/api/rsi/collection').set('x-test-user', 'u1').send({ collecting: false })).status).toBe(200); };
            const ownersLeft = async () => ({
                db: (await pool.query('SELECT user_id FROM agent_feedback ORDER BY user_id')).rows.map((r) => r.user_id),
                memory: learning.getFeedbacks('writer').map((f) => f.userId).sort(),
            });
            /** 이 글이 든 문장이 잠금을 기다릴 때까지 */
            const blocked = async (text: string) => {
                for (let i = 0; i < 200; i++) {
                    if ((await pool.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1`, [`%${text}%`])).rowCount) return;
                    await new Promise((r) => setTimeout(r, 10));
                }
                throw new Error(`기다리는 문장이 없다: ${text}`);
            };

            it('끄기 전에 시작해 끈 뒤에 끝난 저장은 DB 에도 메모리에도 남지 않는다', async () => {
                await store('u2');
                await pool.query(`CREATE FUNCTION hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(254257); RETURN NEW; END $$;
                    CREATE TRIGGER hold BEFORE INSERT ON agent_feedback FOR EACH ROW EXECUTE FUNCTION hold()`);
                await admin.query('SELECT pg_advisory_lock(254257)');
                try {
                    const storing = store('u1');
                    await blocked('INSERT INTO agent_feedback');
                    await turnOff();
                    await admin.query('SELECT pg_advisory_unlock(254257)');
                    expect(await storing).toBeNull();
                } finally {
                    await admin.query('SELECT pg_advisory_unlock_all()');
                    await pool.query('DROP TRIGGER hold ON agent_feedback; DROP FUNCTION hold()');
                }
                expect(await ownersLeft()).toEqual({ db: ['u2'], memory: ['u2'] });
            });

            it('끄는 문장이 도는 사이에 저장을 마친 것도 남지 않는다', async () => {
                await store('u2');
                await prefs(true);
                await admin.query(`BEGIN; SELECT 1 FROM ${SCHEMA}.rsi_collection_prefs FOR UPDATE`);
                const turningOff = turnOff();
                try {
                    await blocked('INSERT INTO rsi_collection_prefs');
                    expect(await store('u1')).not.toBeNull();
                } finally { await admin.query('COMMIT'); }
                await turningOff;
                expect(await ownersLeft()).toEqual({ db: ['u2'], memory: ['u2'] });
            });

            it('끄기 전에 읽기 시작한 복원이 잊은 사용자를 되살리지 않는다', async () => {
                await store('u1');
                await store('u2');
                const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
                let finish = () => {};
                const held = new Promise<void>((r) => { finish = r; });
                const spy = jest.spyOn(pool, 'query').mockImplementationOnce((async (...args: unknown[]) => { const rows = await query(...args); await held; return rows; }) as never);
                const restoring = learning.hydrateFromDb();
                spy.mockRestore();
                await new Promise((r) => setTimeout(r, 100));
                await turnOff();
                finish();
                await restoring;
                expect(await ownersLeft()).toEqual({ db: ['u2'], memory: ['u2'] });
            });

            it('아직 지우지 못한 끈 사용자의 기록은 복원하지 않는다', async () => {
                await store('u1');
                await store('u2');
                await prefs(false);
                await learning.hydrateFromDb();
                expect(await ownersLeft()).toEqual({ db: ['u1', 'u2'], memory: ['u2'] });
            });
        });
    });
});
