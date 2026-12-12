/**
 * GET /api/chat/sessions/summary — 기록 화면 머리 총계(H3, 2026-12-13). 무DB — 집계 함수 mock.
 * 로그인 사용자의 id 로만 센다(쿼리·본문의 다른 id 를 받지 않는다). 미인증은 requireAuth 가 막는다.
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';

let currentUser: { id: string; role: string } | null = null;

jest.mock('../../auth', () => ({
    requireAuth: (req: Request, res: Response, next: NextFunction) => {
        if (!currentUser) return res.status(401).json({ success: false });
        req.user = currentUser as unknown as Request['user'];
        next();
    },
    optionalAuth: (req: Request, _res: Response, next: NextFunction) => {
        if (currentUser) req.user = currentUser as unknown as Request['user'];
        next();
    },
}));

const getHistorySummary = jest.fn();
jest.mock('../../data/history-summary', () => ({ getHistorySummary: (...a: unknown[]) => getHistorySummary(...a) }));
jest.mock('../../data/conversation-db', () => ({ getConversationDB: () => ({}) }));
jest.mock('../../services/chat-service/history-summary-cache', () => ({ historySummaryCache: { invalidate: jest.fn() } }));

import { createSessionController } from '../../controllers/session.controller';

describe('GET /api/chat/sessions/summary', () => {
    const app = express();
    app.use(express.json());
    app.use('/api/chat/sessions', createSessionController());

    beforeEach(() => {
        jest.clearAllMocks();
        currentUser = null;
    });

    it('로그인 사용자의 대화·작업·폴더 수를 돌려준다', async () => {
        currentUser = { id: 'u1', role: 'user' };
        getHistorySummary.mockResolvedValue({ conversations: 312, agentTasks: 28, folders: 3 });
        const r = await request(app).get('/api/chat/sessions/summary?userId=someone-else');
        expect(r.status).toBe(200);
        expect(r.body.data).toEqual({ conversations: 312, agentTasks: 28, folders: 3 });
        expect(getHistorySummary).toHaveBeenCalledWith('u1');
    });

    it('미인증이면 세지 않는다', async () => {
        const r = await request(app).get('/api/chat/sessions/summary');
        expect(r.status).toBe(401);
        expect(getHistorySummary).not.toHaveBeenCalled();
    });
});
