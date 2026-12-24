/**
 * 중단된 답(241) — 저장 상태·시각과 이력 응답, 되돌리기. TEST_DATABASE_URL 이 있을 때만 돈다(CI 단위 단계는 건너뜀).
 */
jest.mock('../models/unified-database', () => ({ ...jest.requireActual('../models/unified-database'), getPool: jest.fn() }));
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';
import { getPool } from '../models/unified-database';
import { addMessage, getMessages, loadMessagesForSessions } from '../conversation-messages';
import { ConversationRepository } from '../repositories/conversation-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_interrupted_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const MIGRATIONS = join(__dirname, '../../../../../db/migrations');
const UP = readFileSync(join(MIGRATIONS, '241_conversation_message_interrupted.sql'), 'utf8');
const DOWN = readFileSync(join(MIGRATIONS, 'rollbacks/241_conversation_message_interrupted.sql'), 'utf8');

describeOrSkip('중단된 답(241) — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA},public` });
        (getPool as jest.Mock).mockReturnValue(pool);
        await pool.query(`CREATE TABLE conversation_sessions (id TEXT PRIMARY KEY, user_id TEXT, updated_at TIMESTAMPTZ DEFAULT NOW())`);
        await pool.query(`CREATE TABLE conversation_messages (
            id SERIAL PRIMARY KEY, session_id TEXT NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL, content TEXT NOT NULL, model TEXT, agent_id TEXT, thinking TEXT, reasoning_summary TEXT,
            tokens INTEGER, response_time_ms INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(), client_message_id TEXT, sources JSONB, images JSONB, search_count INTEGER)`);
        await pool.query(`CREATE UNIQUE INDEX ON conversation_messages (session_id, client_message_id, role) WHERE client_message_id IS NOT NULL`);
        await pool.query(`INSERT INTO conversation_sessions (id, user_id) VALUES ('s1', 'u1')`);
        await pool.query(`INSERT INTO conversation_messages (session_id, role, content, created_at) VALUES ('s1', 'assistant', '옛 답', '2020-01-01')`);
        await pool.query(UP);
        await pool.query(UP);
    });

    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });

    it('빈 본문도 상태와 함께 저장되고, 중단된 때로 놓여 뒤이은 질문보다 앞에 온다', async () => {
        await addMessage('s1', 'user', '첫 질문');
        const interruptedAt = new Date();
        await new Promise((r) => setTimeout(r, 5));
        await addMessage('s1', 'user', '다시 질문');
        await addMessage('s1', 'assistant', '', { thinking: '생각', clientMessageId: 'm1', interruptedAt });
        await addMessage('s1', 'assistant', '끝난 답', { clientMessageId: 'm2' });

        const rows = await getMessages('s1');
        expect(rows.map((m) => [m.role, m.content, m.interrupted])).toEqual([
            ['assistant', '옛 답', undefined],
            ['user', '첫 질문', undefined],
            ['assistant', '', true],
            ['user', '다시 질문', undefined],
            ['assistant', '끝난 답', undefined],
        ]);
        expect(rows[2].thinking).toBe('생각');
    });

    it('다음 질문과 같은 밀리초에 중단된 답은 그 질문보다 앞에 놓인다', async () => {
        await pool.query(`INSERT INTO conversation_sessions (id, user_id) VALUES ('s2', 'u2')`);
        const put = (role: string, content: string, at: string, interrupted = false) => pool.query(
            'INSERT INTO conversation_messages (session_id, role, content, created_at, interrupted, model) VALUES ($1, $2, $3, $4, $5, $6)', ['s2', role, content, at, interrupted, 'm']);
        const [asked, cut] = ['2026-12-24T00:00:00.000Z', '2026-12-24T00:00:01.000Z'];
        await put('user', '첫 질문', asked);
        await put('user', '다시 질문', cut); // 새 질문이 먼저 저장되고 중단된 답이 나중에 저장된다
        await put('assistant', '', cut, true);
        const order = (await getMessages('s2')).map((m) => m.content);
        expect(order).toEqual(['첫 질문', '', '다시 질문']);
        expect((await new ConversationRepository(pool).getSessionMessages('s2')).map((m) => m.content)).toEqual(order);
        // 최근 몇 건만 자를 때도 같은 순서의 뒤쪽을 남긴다
        const rows = (await pool.query(`SELECT * FROM conversation_sessions WHERE id = 's2'`)).rows;
        const last = async (n: number) => (await loadMessagesForSessions(rows, { maxMessagesPerSession: n }))[0].messages?.map((m) => m.content);
        expect(await last(1)).toEqual(['다시 질문']);
        expect(await last(2)).toEqual(['', '다시 질문']);
    });

    it('글 없이 중단된 답은 수에 들지 않고, 일부라도 받은 답은 든다', async () => {
        await pool.query(`INSERT INTO conversation_sessions (id, user_id) VALUES ('s3', 'u3')`);
        await addMessage('s3', 'user', '질문', { model: 'counted' });
        await addMessage('s3', 'assistant', '', { model: 'counted', interruptedAt: new Date() });
        await addMessage('s3', 'assistant', '받은 데까지', { model: 'counted', interruptedAt: new Date() });
        const repo = new ConversationRepository(pool);
        expect((await repo.getUserDailyUsage('u3', 1)).map((d) => Number(d.messages))).toEqual([2]);
        expect((await repo.getModelUsageCounts(1)).find((m) => m.model === 'counted')?.count).toBe('1');
    });

    it('다른 트랜잭션이 표를 잡고 있으면 잠깐만 기다리고 실패한다 — 그 연결의 다음 작업에는 상한이 남지 않는다', async () => {
        const holder = await pool.connect();
        const runner = await pool.connect();
        try {
            await holder.query('BEGIN');
            await holder.query('SELECT 1 FROM conversation_messages LIMIT 1');
            // 마이그레이션 러너와 같은 방식 — 파일 하나를 BEGIN…COMMIT 으로 감싼다
            await runner.query('BEGIN');
            const startedAt = Date.now();
            await expect(runner.query(UP)).rejects.toMatchObject({ code: '55P03' });
            expect(Date.now() - startedAt).toBeLessThan(10_000);
            await runner.query('ROLLBACK');
            expect((await runner.query('SHOW lock_timeout')).rows[0].lock_timeout).toBe('0');
        } finally {
            await holder.query('ROLLBACK');
            holder.release();
            runner.release();
        }
    }, 20_000);

    it('되돌리면 빈 중단 답은 지워지고 나머지는 남는다', async () => {
        await addMessage('s1', 'assistant', '받은 데까지', { clientMessageId: 'm3', interruptedAt: new Date() });
        await pool.query(DOWN);
        const left = await pool.query<{ content: string }>(`SELECT content FROM conversation_messages WHERE session_id = 's1' ORDER BY id`);
        expect(left.rows.map((r) => r.content)).toEqual(['옛 답', '첫 질문', '다시 질문', '끝난 답', '받은 데까지']);
    });
});
