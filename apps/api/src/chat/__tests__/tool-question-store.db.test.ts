/**
 * 도구 대화의 질문 저장 — 실제 Postgres. TEST_DATABASE_URL 이 없으면 skip 한다(일회용 컨테이너 전용).
 * 한 질문은 도구 차례가 몇 번이든 행과 감사 기록이 하나고, 이 세션에 없는 질문은 이어 가는 모양이어도 남는다.
 */
jest.mock('../../data/models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const mockAudit = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../../data/conversation-audit', () => ({ recordAuditLog: (...a: unknown[]) => mockAudit(...a) }));

import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { getPool } from '../../data/models/unified-database';
import { saveToolConversationQuestion } from '../request-persistence';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_tool_question_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeOrSkip('도구 대화의 질문 저장 — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;
    const save = (sessionId: string, questionKey: string | null, continuing: boolean, persistContent = true) =>
        saveToolConversationQuestion({ sessionId, userId: 'u', message: '질문', model: 'm', persistContent, questionKey, continuing });
    const rows = async (sessionId: string) => (await pool.query<{ client_message_id: string | null }>(
        'SELECT client_message_id FROM conversation_messages WHERE session_id = $1 ORDER BY id', [sessionId])).rows.map((r) => r.client_message_id);

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA},public` });
        (getPool as jest.Mock).mockReturnValue(pool);
        await pool.query(`CREATE TABLE conversation_sessions (id TEXT PRIMARY KEY, user_id TEXT, updated_at TIMESTAMPTZ DEFAULT NOW())`);
        await pool.query(`CREATE TABLE conversation_messages (
            id SERIAL PRIMARY KEY, session_id TEXT NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL, content TEXT NOT NULL, model TEXT, agent_id TEXT, thinking TEXT, tokens INTEGER, response_time_ms INTEGER,
            created_at TIMESTAMPTZ DEFAULT NOW(), client_message_id TEXT, sources JSONB, images JSONB, search_count INTEGER, interrupted BOOLEAN NOT NULL DEFAULT FALSE)`);
        await pool.query(`CREATE UNIQUE INDEX ON conversation_messages (session_id, client_message_id, role) WHERE client_message_id IS NOT NULL`);
        await pool.query(`INSERT INTO conversation_sessions (id) VALUES ('a'), ('b'), ('c'), ('d')`);
    });
    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });
    beforeEach(() => mockAudit.mockClear());

    it('새 질문 뒤의 도구 차례는 남기지 않고, 새로 한 같은 질문은 다시 남긴다', async () => {
        await save('a', 'k1', false);
        await save('a', 'k1', true);
        await save('a', 'k1', true);
        expect(await rows('a')).toEqual(['k1']);
        expect(mockAudit).toHaveBeenCalledTimes(1);
        await save('a', 'k1', false);
        expect(await rows('a')).toEqual(['k1', null]);
        expect(mockAudit).toHaveBeenCalledTimes(2);
    });

    it('이 세션에 없는 질문은 이어 가는 모양이어도 남긴다 — 다른 세션의 행은 근거가 아니다', async () => {
        await save('b', 'k1', true);
        expect(await rows('b')).toEqual(['k1']);
        expect(mockAudit).toHaveBeenCalledTimes(1);
    });

    it('한꺼번에 온 같은 차례도 행은 하나다', async () => {
        await Promise.all([1, 2, 3, 4].map(() => save('c', 'k2', true)));
        expect(await rows('c')).toEqual(['k2']);
    });

    it('질문이 없거나 본문을 남기지 않는 대화는 감사 기록만 남긴다', async () => {
        await save('d', null, true);
        await save('d', 'k3', true, false);
        expect(await rows('d')).toEqual([]);
        expect(mockAudit).toHaveBeenCalledTimes(2);
    });
});
