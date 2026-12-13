/**
 * 대화 고정(227) — PATCH /api/chat/sessions/:id {pinned}. 폴더·태그와 같은 소유권 검사(로그인한 본인 세션만)를 그대로 쓰고,
 * 상한을 넘으면 409 PIN_LIMIT(웹이 코드로 안내 문구를 고른다). 목록 응답에는 pinnedAt 이 실린다(없으면 null).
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

const mockDb = {
    getSession: jest.fn(),
    getSessionsByUserId: jest.fn(),
    updateSessionOrganization: jest.fn(),
    setSessionPinned: jest.fn(),
};
jest.mock('../../data/conversation-db', () => ({ getConversationDB: () => mockDb }));
jest.mock('../../data/conversation-folders', () => ({ isFolderOwnedBy: jest.fn(async () => true) }));
jest.mock('../../services/chat-service/history-summary-cache', () => ({ historySummaryCache: { invalidate: jest.fn() } }));
jest.mock('../../services/chat-service/turn-integrations', () => ({ collectHiddenSessionIds: jest.fn(async () => new Set()) }));

import { createSessionController } from '../session.controller';
import { SessionPinLimitError } from '../../data/conversation-session-pin';
import { errorHandler } from '../../utils/error-handler';

function makeApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/chat/sessions', createSessionController());
    app.use(errorHandler);
    return app;
}

describe('대화 고정(227) — PATCH {pinned}', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        currentUser = { id: 'u1', role: 'user' };
        mockDb.getSession.mockResolvedValue({ id: 's1', userId: 'u1', messages: [] });
    });

    test('본인 세션을 고정하면 고정 시각을 돌려준다 — 폴더·태그는 건드리지 않는다', async () => {
        mockDb.setSessionPinned.mockResolvedValue('2026-12-13T01:02:03.000Z');
        const r = await request(makeApp()).patch('/api/chat/sessions/s1').send({ pinned: true });
        expect(r.status).toBe(200);
        expect(r.body.data).toEqual({ updated: true, pinnedAt: '2026-12-13T01:02:03.000Z' });
        expect(mockDb.setSessionPinned).toHaveBeenCalledWith('s1', 'u1', true);
        expect(mockDb.updateSessionOrganization).not.toHaveBeenCalled();
    });

    test('풀면 pinnedAt null', async () => {
        mockDb.setSessionPinned.mockResolvedValue(null);
        const r = await request(makeApp()).patch('/api/chat/sessions/s1').send({ pinned: false });
        expect(r.status).toBe(200);
        expect(r.body.data).toEqual({ updated: true, pinnedAt: null });
    });

    test('상한을 넘으면 409 PIN_LIMIT', async () => {
        mockDb.setSessionPinned.mockRejectedValue(new SessionPinLimitError('대화는 최대 10개까지 고정할 수 있습니다'));
        const r = await request(makeApp()).patch('/api/chat/sessions/s1').send({ pinned: true });
        expect(r.status).toBe(409);
        expect(r.body.error.code).toBe('PIN_LIMIT');
    });

    test('남의 세션 · 게스트는 403 — 고정을 시도하지 않는다', async () => {
        mockDb.getSession.mockResolvedValue({ id: 's1', userId: 'someone-else', messages: [] });
        currentUser = { id: 'u1', role: 'admin' }; // 관리자도 남의 대화는 정리하지 못한다(폴더·태그와 같은 규칙)
        expect((await request(makeApp()).patch('/api/chat/sessions/s1').send({ pinned: true })).status).toBe(403);
        currentUser = null;
        mockDb.getSession.mockResolvedValue({ id: 's2', anonSessionId: 'anon-1', messages: [] });
        expect((await request(makeApp()).patch('/api/chat/sessions/s2?anonSessionId=anon-1').send({ pinned: true })).status).toBe(403);
        expect(mockDb.setSessionPinned).not.toHaveBeenCalled();
    });

    test('불린이 아니면 400', async () => {
        const r = await request(makeApp()).patch('/api/chat/sessions/s1').send({ pinned: 'yes' });
        expect(r.status).toBe(400);
        expect(mockDb.setSessionPinned).not.toHaveBeenCalled();
    });

    test('폴더와 고정을 함께 보내면 둘 다 바꾸고 둘 다 돌려준다', async () => {
        mockDb.updateSessionOrganization.mockResolvedValue({ folderId: 'f1', tags: [] });
        mockDb.setSessionPinned.mockResolvedValue('2026-12-13T01:02:03.000Z');
        const r = await request(makeApp()).patch('/api/chat/sessions/s1').send({ folderId: 'f1', pinned: true });
        expect(r.status).toBe(200);
        expect(r.body.data).toEqual({ updated: true, folderId: 'f1', tags: [], pinnedAt: '2026-12-13T01:02:03.000Z' });
    });

    test('목록 응답에 pinnedAt 이 실린다 — 고정하지 않은 대화는 null', async () => {
        mockDb.getSessionsByUserId.mockResolvedValue([
            { id: 'a', title: 'A', created_at: 'c', updated_at: 'u', pinnedAt: '2026-12-13T00:00:00.000Z', messages: [] },
            { id: 'b', title: 'B', created_at: 'c', updated_at: 'u', messages: [] },
        ]);
        const r = await request(makeApp()).get('/api/chat/sessions');
        expect(r.status).toBe(200);
        expect(r.body.data.sessions.map((s: { id: string; pinnedAt: unknown }) => [s.id, s.pinnedAt])).toEqual([
            ['a', '2026-12-13T00:00:00.000Z'],
            ['b', null],
        ]);
    });
});
