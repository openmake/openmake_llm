/**
 * 다시 연 대화의 👍/👎(시안 D10) — GET /api/chat/sessions/:id/messages 가 같은 응답에 요청한 사용자의 마지막 신호를 싣는다.
 * 따로 묻는 요청은 없다. 손님은 묻지 않고, 조회가 실패해도 이력은 그대로 200 이다.
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';

jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

let currentUser: { id: string; role: string } | null = null;
jest.mock('../../auth', () => ({
    requireAuth: (req: Request, _res: Response, next: NextFunction) => { if (currentUser) req.user = currentUser as never; next(); },
    optionalAuth: (req: Request, _res: Response, next: NextFunction) => { if (currentUser) req.user = currentUser as never; next(); },
}));

const mockDb = { getSession: jest.fn(), getMessages: jest.fn() };
jest.mock('../../data/conversation-db', () => ({ getConversationDB: () => mockDb }));
const mockQuery = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: mockQuery }) }));
jest.mock('../../services/chat-service/history-summary-cache', () => ({ historySummaryCache: { invalidate: jest.fn() } }));

import { createSessionController } from '../session.controller';

function makeApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/chat/sessions', createSessionController());
    return app;
}

const MESSAGES = [
    { id: '1', sessionId: 's1', role: 'user', content: '질문', timestamp: 't' },
    { id: '2', sessionId: 's1', role: 'assistant', content: '답', timestamp: 't', clientMessageId: 'm-1' },
    { id: '3', sessionId: 's1', role: 'assistant', content: '옛 답', timestamp: 't' },
];

describe('GET /:sessionId/messages — 내 👍/👎', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockDb.getMessages.mockResolvedValue(MESSAGES);
    });

    test('로그인 사용자 — 그 세션 · 그 사용자로 한 번 묻고 답에 feedback 을 싣는다', async () => {
        currentUser = { id: 'u1', role: 'user' };
        mockDb.getSession.mockResolvedValue({ id: 's1', userId: 'u1' });
        mockQuery.mockResolvedValue({ rows: [{ message_id: 'm-1', signal: 'thumbs_up' }] });
        const r = await request(makeApp()).get('/api/chat/sessions/s1/messages');
        expect(r.status).toBe(200);
        expect(r.body.data.messages.map((m: { content: string; feedback?: string }) => [m.content, m.feedback])).toEqual([
            ['질문', undefined],
            ['답', 'thumbs_up'],
            ['옛 답', undefined],
        ]);
        expect(mockQuery).toHaveBeenCalledTimes(1);
        expect(mockQuery.mock.calls[0][1]).toEqual(['s1', 'u1']);
    });

    test('손님 — 피드백을 묻지 않는다', async () => {
        currentUser = null;
        mockDb.getSession.mockResolvedValue({ id: 's1', anonSessionId: 'anon-1' });
        const r = await request(makeApp()).get('/api/chat/sessions/s1/messages?anonSessionId=anon-1');
        expect(r.status).toBe(200);
        expect(r.body.data.messages).toEqual(MESSAGES);
        expect(mockQuery).not.toHaveBeenCalled();
    });

    test('조회가 실패해도 이력은 그대로 200', async () => {
        currentUser = { id: 'u1', role: 'user' };
        mockDb.getSession.mockResolvedValue({ id: 's1', userId: 'u1' });
        mockQuery.mockRejectedValue(new Error('db down'));
        const r = await request(makeApp()).get('/api/chat/sessions/s1/messages');
        expect(r.status).toBe(200);
        expect(r.body.data.messages).toEqual(MESSAGES);
    });
});
