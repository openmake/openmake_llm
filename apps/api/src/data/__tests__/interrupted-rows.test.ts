/**
 * 중단된 답을 읽는 규칙이 실제 조회에 걸려 있는가 — 글 없이 중단된 답은 수·관리자 목록·CSV 에서 빠지고, 대화 순서는 한 규칙을 쓴다.
 * DB 없이 조회 문장만 본다(값까지 보는 것은 message-interrupted.db.test.ts).
 */
const query = jest.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as Array<Record<string, unknown>>, rowCount: 0 }));
jest.mock('../models/unified-database', () => ({ ...jest.requireActual('../models/unified-database'), getPool: () => ({ query: (sql: string, params?: unknown[]) => query(sql, params) }) }));

import { readFileSync } from 'fs';
import { join } from 'path';
import type { Pool } from 'pg';
import type { Request, Response } from 'express';
import { getMessages, loadMessagesForSessions } from '../conversation-messages';
import { getSession } from '../conversation-sessions';
import { ConversationRepository } from '../repositories/conversation-repository';
import { ShareTx } from '../repositories/conversation-share-repository';
import { exportConversations, getStats, getConversations } from '../../controllers/admin-conversations.controller';
import { MESSAGE_ORDER, MESSAGE_ORDER_NEWEST_FIRST, notBlankInterrupted } from '../interrupted-rows';

const pool = { query: (sql: string, params?: unknown[]) => query(sql, params) } as unknown as Pool;
/** conversation_messages 를 읽은 조회 문장 */
const reads = () => query.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes('conversation_messages'));

function response() {
    const sent: { body?: unknown; json?: { data?: { conversations?: unknown[] } } } = {};
    const res = { setHeader: () => res, status: () => res, json: (v: never) => { sent.json = v; return res; }, send: (v: unknown) => { sent.body = v; return res; } };
    return { res: res as unknown as Response, sent };
}

beforeEach(() => { query.mockReset().mockResolvedValue({ rows: [], rowCount: 0 }); });

describe('글 없이 중단된 답을 빼는 곳', () => {
    const repo = new ConversationRepository(pool);
    it.each<[string, () => Promise<unknown>, string | undefined]>([
        ['관리자 일별 대화량', () => repo.getDailyConversationCounts(7), undefined],
        ['모델별 답변 수', () => repo.getModelUsageCounts(7), undefined],
        ['본인 일별 사용량', () => repo.getUserDailyUsage('u1', 7), 'm'],
        ['공유한 대화', () => new ShareTx(pool as never).loadMessages('s1', 10), undefined],
    ])('%s', async (_name, read, alias) => {
        await read();
        expect(reads()).toHaveLength(1);
        expect(reads()[0]).toContain(notBlankInterrupted(alias));
    });

    it('관리자 통계의 전체 메시지 수', async () => {
        query.mockResolvedValue({ rows: [{ today_queries: '1', today_queries_prev_week: '1', total_messages: '1', total_sessions: '1' }], rowCount: 1 });
        await getStats({} as Request, response().res);
        expect(reads()[0]).toContain(`WHERE ${notBlankInterrupted()}) AS total_messages`);
    });

    it('관리자 목록 — 건수와 목록이 같은 조건이고, 일부만 받은 답은 표시한다', async () => {
        const row = { id: 1, session_id: 's1', role: 'assistant', content: '받은 데까지', model: 'm', created_at: 't', session_title: null, user_email: null };
        query.mockResolvedValueOnce({ rows: [{ total: '2' }], rowCount: 1 }).mockResolvedValueOnce({ rows: [{ ...row, interrupted: true }, { ...row, id: 2, interrupted: false }], rowCount: 2 });
        const { res, sent } = response();
        await getConversations({ query: {} } as unknown as Request, res);
        expect(reads()).toHaveLength(2);
        for (const sql of reads()) expect(sql).toContain(`WHERE ${notBlankInterrupted('cm')}`);
        expect(sent.json?.data?.conversations).toEqual([expect.objectContaining({ id: '1', interrupted: true }), expect.objectContaining({ id: '2', interrupted: false })]);
    });

    it('관리자 CSV — 일부만 받은 답은 interrupted 열로 표시한다', async () => {
        query.mockResolvedValue({ rows: [{ created_at: 't', role: 'assistant', content: '받은 데까지', model: 'm', session_title: null, user_email: null, interrupted: true }], rowCount: 1 });
        const { res, sent } = response();
        await exportConversations({ query: {} } as unknown as Request, res);
        expect(reads()[0]).toContain(`WHERE ${notBlankInterrupted('cm')}`);
        const [header, line] = String(sent.body).split('\n');
        expect(header.split(',').at(-1)).toBe('interrupted');
        expect(line).toMatch(/true"?$/);
    });
});

it('대화를 읽는 곳은 모두 같은 순서를 쓴다', async () => {
    await getMessages('s1');
    await new ConversationRepository(pool).getSessionMessages('s1');
    await new ShareTx(pool as never).loadMessages('s1', 10);
    query.mockResolvedValueOnce({ rows: [{ id: 's1', user_id: 'u1', title: 't', created_at: new Date(), updated_at: new Date() }], rowCount: 1 });
    await getSession('s1');
    const ordered = reads().filter((sql) => /ORDER BY/.test(sql));
    expect(ordered).toHaveLength(4);
    for (const sql of ordered) expect(sql).toContain(`ORDER BY ${MESSAGE_ORDER}`);
});

it('세션마다 최근 몇 건만 자를 때도 같은 순서를 뒤에서부터 센다', async () => {
    await loadMessagesForSessions([{ id: 's1', created_at: new Date(), updated_at: new Date() }] as never, { maxMessagesPerSession: 2 });
    expect(reads()[0]).toContain(`PARTITION BY session_id ORDER BY ${MESSAGE_ORDER_NEWEST_FIRST}`);
    expect(reads()[0]).toContain(`ORDER BY session_id, ${MESSAGE_ORDER}`);
});

it('마이그레이션 241 은 잠금을 잠깐만 기다린다 — 열을 더하기 전에 상한을 건다', () => {
    const sql = readFileSync(join(__dirname, '../../../../../db/migrations/241_conversation_message_interrupted.sql'), 'utf8').replace(/^--.*$/gm, '');
    expect(sql).toMatch(/SET LOCAL lock_timeout = '\d+s';\s*ALTER TABLE conversation_messages/);
});
