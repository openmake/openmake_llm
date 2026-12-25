/**
 * 대화 목록·메시지의 limit — 상한을 넘으면 상한만큼만 읽고, 음수·0·글자는 DB 까지 가지 않는다.
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';

let currentUser: { id: string; role: string } | null = null;
jest.mock('../../auth', () => ({
    requireAuth: (req: Request, _res: Response, next: NextFunction) => { if (currentUser) req.user = currentUser as never; next(); },
    optionalAuth: (req: Request, _res: Response, next: NextFunction) => { if (currentUser) req.user = currentUser as never; next(); },
}));
const db = {
    getSession: jest.fn(async () => ({ id: 's1', userId: 'u1', anonSessionId: 'anon-1' })), getMessages: jest.fn(async (_id: string, _limit: number) => []),
    getSessionsByUserId: jest.fn(async (_id: string, _limit: number) => []), getSessionsByAnonId: jest.fn(async (_id: string, _limit: number) => []),
    getAllSessions: jest.fn(async (_limit: number, _offset: number) => []), countAllSessions: jest.fn(async () => 0), searchSessions: jest.fn(async () => []),
};
jest.mock('../../data/conversation-db', () => ({ getConversationDB: () => db }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: async () => ({ rows: [], rowCount: 0 }) }) }));
jest.mock('../../services/chat-service/history-summary-cache', () => ({ historySummaryCache: { invalidate: jest.fn() } }));
jest.mock('../../services/chat-service/turn-integrations', () => ({ collectHiddenSessionIds: async () => new Set() }));

import { CONVERSATION_LIMITS } from '../../config/runtime-limits';
import { createSessionController } from '../session.controller';

const app = express();
app.use('/api/chat/sessions', createSessionController());
const get = async (path: string, limit?: string): Promise<void> => {
    const r = await request(app).get(path).query(limit === undefined ? {} : { limit });
    expect(r.status).toBe(200);
};
const LIST_MAX = CONVERSATION_LIMITS.SESSION_LIST_MAX;

beforeEach(() => { jest.clearAllMocks(); currentUser = { id: 'u1', role: 'user' }; });

test.each<[string | undefined, number]>([[undefined, 50], ['100', 100], ['999999', LIST_MAX], ['-5', 1], ['0', 50], ['abc', 50]])('대화 목록 limit=%s → %i', async (raw, expected) => {
    await get('/api/chat/sessions', raw);
    expect(db.getSessionsByUserId.mock.calls[0][1]).toBe(expected);
});

test('익명 목록과 관리자 전체 목록도 같은 상한이다', async () => {
    currentUser = { id: 'admin1', role: 'admin' };
    await get('/api/chat/sessions?viewAll=true', '999999');
    expect(db.getAllSessions.mock.calls[0][0]).toBe(LIST_MAX);
    currentUser = null;
    await get('/api/chat/sessions?anonSessionId=anon-1', '999999');
    expect(db.getSessionsByAnonId.mock.calls[0][1]).toBe(LIST_MAX);
});

test.each<[string | undefined, number]>([[undefined, 100], ['200', 200], ['999999', CONVERSATION_LIMITS.MESSAGES_MAX], ['-5', 1]])('메시지 limit=%s → %i', async (raw, expected) => {
    await get('/api/chat/sessions/s1/messages', raw);
    expect(db.getMessages.mock.calls[0][1]).toBe(expected);
});
