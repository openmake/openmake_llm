/**
 * 도구 대화의 질문 저장 — 실제 Postgres. TEST_DATABASE_URL 이 없으면 skip 한다(일회용 컨테이너 전용).
 * 서버가 내준 도구 호출의 결과를 가져온 요청만 건너뛰고, 본문의 행과 감사 기록은 늘 짝이다.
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
import { saveToolConversationAnswer, saveToolConversationQuestion } from '../request-persistence';
import { issuedCallsKey } from '../tool-conversation';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_tool_question_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeOrSkip('도구 대화의 질문 저장 — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;
    const CALLS = [{ id: 'c1', type: 'function' as const, function: { name: 'read', arguments: '{}' } }];
    const ask = (sessionId: string, questionKey: string | null, answeredCallsKey: string | null = null, persistContent = true) =>
        saveToolConversationQuestion({ sessionId, userId: 'u', message: '질문', model: 'm', persistContent, toolConversation: { questionKey, answeredCallsKey } });
    const answer = (sessionId: string, questionKey: string) =>
        saveToolConversationAnswer({ sessionId, userId: 'u', response: '', model: 'm', responseTime: 1, persistContent: true, questionKey, calls: CALLS });
    const asked = () => mockAudit.mock.calls.filter(([a]) => (a as { messageRole: string }).messageRole === 'user').length;
    const rows = async (sessionId: string, role = 'user') => (await pool.query<{ key: string | null }>(
        'SELECT client_message_id AS key FROM conversation_messages WHERE session_id = $1 AND role = $2 ORDER BY id', [sessionId, role])).rows.map((r) => r.key);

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
        await pool.query(`INSERT INTO conversation_sessions (id) VALUES ('a'), ('b'), ('c'), ('d'), ('e'), ('f')`);
    });
    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });
    beforeEach(() => mockAudit.mockClear());

    it('내준 호출의 결과를 가져온 요청은 한 번 건너뛰고, 되풀이하면 남긴다', async () => {
        const key = issuedCallsKey('k1', CALLS);
        await ask('a', 'k1');
        await answer('a', 'k1');
        expect(await rows('a', 'assistant')).toEqual([key]);
        await ask('a', 'k1', key);
        expect([(await rows('a')).length, asked(), await rows('a', 'assistant')]).toEqual([1, 1, [null]]);
        await ask('a', 'k1', key);
        expect([(await rows('a')).length, asked()]).toEqual([2, 2]);
    });

    it('다른 세션에서 내준 호출이나 내준 적 없는 호출로는 건너뛰지 않는다', async () => {
        await answer('a', 'k1');
        await ask('b', 'k1', issuedCallsKey('k1', CALLS));
        expect([(await rows('b')).length, asked()]).toEqual([1, 1]);
    });

    it('한꺼번에 온 요청도 본문과 감사 기록의 수가 같다. 내준 호출 하나는 한 요청만 쓴다', async () => {
        await Promise.all([1, 2, 3, 4].map(() => ask('c', 'k2')));
        expect([(await rows('c')).length, asked()]).toEqual([4, 4]);
        await answer('c', 'k2');
        await Promise.all([1, 2, 3, 4].map(() => ask('c', 'k2', issuedCallsKey('k2', CALLS))));
        expect([(await rows('c')).length, asked()]).toEqual([7, 7]);
    });

    it('쓰지 않은 호출과 id 가 같은 답도 새 행으로 남는다', async () => {
        await answer('e', 'k4');
        await answer('e', 'k4');
        expect(await rows('e', 'assistant')).toEqual([null, issuedCallsKey('k4', CALLS)]);
    });

    it('호출이 같은 답이 한꺼번에 와도 저장한 답과 감사 기록의 수가 같고, 그 호출은 한 요청만 쓴다', async () => {
        const answered = () => mockAudit.mock.calls.filter(([a]) => (a as { messageRole: string }).messageRole === 'assistant').length;
        for (let round = 1; round <= 5; round += 1) {
            await Promise.all([1, 2, 3, 4].map(() => answer('f', 'k5')));
            const kept = await rows('f', 'assistant');
            expect([kept.length, answered()]).toEqual([4 * round, 4 * round]);
            expect(kept.filter((key) => key !== null)).toEqual([issuedCallsKey('k5', CALLS)]);
        }
        await Promise.all([1, 2, 3].map(() => ask('f', 'k5', issuedCallsKey('k5', CALLS))));
        expect([(await rows('f')).length, asked()]).toEqual([2, 2]);
        expect((await rows('f', 'assistant')).every((key) => key === null)).toBe(true);
    });

    it('질문이 없거나 본문을 남기지 않는 대화는 감사 기록만 남긴다', async () => {
        await ask('d', null);
        await ask('d', 'k3', issuedCallsKey('k3', CALLS), false);
        expect([await rows('d'), asked()]).toEqual([[], 2]);
    });
});
