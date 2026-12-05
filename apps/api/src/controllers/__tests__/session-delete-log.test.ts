/**
 * 대화 삭제는 서버 로그에 한 줄을 남긴다 — 성공 응답은 요청 로그에 debug 로만 남아(운영 info 에선 안 보임)
 * 삭제 요청이 서버에 닿았는지 알 수 없었다(2026-12-05 "대화 삭제에 실패했습니다" 조사 — 웹은 응답을 못 받았는데
 * 서버는 지웠을 수 있는 경우를 가릴 수 없었다). 익명 세션 id(소유 증명)는 남기지 않는다.
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';

const mockInfo = jest.fn();
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: mockInfo, warn: jest.fn(), debug: jest.fn(), error: jest.fn() }),
}));

let currentUser: { id: string; role: string } | null = null;
jest.mock('../../auth', () => ({
    requireAuth: (req: Request, _res: Response, next: NextFunction) => { if (currentUser) req.user = currentUser as never; next(); },
    optionalAuth: (req: Request, _res: Response, next: NextFunction) => { if (currentUser) req.user = currentUser as never; next(); },
}));

const mockDb = { getSession: jest.fn(), deleteSession: jest.fn() };
jest.mock('../../data/conversation-db', () => ({ getConversationDB: () => mockDb }));
jest.mock('../../services/chat-service/history-summary-cache', () => ({ historySummaryCache: { invalidate: jest.fn() } }));

import { createSessionController } from '../session.controller';

function makeApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/chat/sessions', createSessionController());
    return app;
}

const deleteLines = () => mockInfo.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('세션 삭제'));

describe('DELETE /api/chat/sessions/:id — 삭제 기록', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        currentUser = { id: 'u1', role: 'user' };
    });

    test('본인 세션을 지우면 세션 id·결과·주체를 info 로 남긴다', async () => {
        mockDb.getSession.mockResolvedValue({ id: 's1', userId: 'u1' });
        mockDb.deleteSession.mockResolvedValue(true);
        const r = await request(makeApp()).delete('/api/chat/sessions/s1?anonSessionId=anon-secret');
        expect(r.status).toBe(200);
        expect(deleteLines()).toEqual(['[SessionController] 세션 삭제 sessionId=s1 deleted=true by=user:u1']);
        expect(deleteLines().join('\n')).not.toContain('anon-secret');
    });

    test('이미 없는 세션(관리자 재시도)은 deleted=false 로 남는다', async () => {
        currentUser = { id: 'a1', role: 'admin' };
        mockDb.getSession.mockResolvedValue(undefined);
        mockDb.deleteSession.mockResolvedValue(false);
        const r = await request(makeApp()).delete('/api/chat/sessions/gone');
        expect(r.status).toBe(200);
        expect(r.body.data).toEqual({ deleted: false });
        expect(deleteLines()).toEqual(['[SessionController] 세션 삭제 sessionId=gone deleted=false by=user:a1']);
    });

    test('경로 값의 줄바꿈 등은 그대로 찍지 않는다(로그 줄 위조 방지)', async () => {
        currentUser = { id: 'a1', role: 'admin' };
        mockDb.getSession.mockResolvedValue(undefined);
        mockDb.deleteSession.mockResolvedValue(false);
        await request(makeApp()).delete(`/api/chat/sessions/${encodeURIComponent('x\n[Fake] 위조 줄')}`);
        const lines = deleteLines();
        expect(lines).toHaveLength(1);
        expect(lines[0]).not.toContain('\n');
        expect(lines[0]).toMatch(/^\[SessionController\] 세션 삭제 sessionId=x_+.* deleted=false by=user:a1$/);
    });

    test('게스트(익명 세션 소유)는 by=anon', async () => {
        currentUser = null;
        mockDb.getSession.mockResolvedValue({ id: 's2', anonSessionId: 'anon-1' });
        mockDb.deleteSession.mockResolvedValue(true);
        const r = await request(makeApp()).delete('/api/chat/sessions/s2?anonSessionId=anon-1');
        expect(r.status).toBe(200);
        expect(deleteLines()).toEqual(['[SessionController] 세션 삭제 sessionId=s2 deleted=true by=anon']);
    });

    test('권한 없는 요청(403)은 지우지 않고 삭제 기록도 없다', async () => {
        mockDb.getSession.mockResolvedValue({ id: 's3', userId: 'someone-else' });
        const r = await request(makeApp()).delete('/api/chat/sessions/s3');
        expect(r.status).toBe(403);
        expect(mockDb.deleteSession).not.toHaveBeenCalled();
        expect(deleteLines()).toEqual([]);
    });
});
