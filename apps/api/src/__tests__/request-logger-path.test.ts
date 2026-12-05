/**
 * 요청 로그의 경로는 마운트 접두까지 담은 전체 경로다(쿼리는 뺀다).
 * 종전엔 `req.path` 라 하위 라우터 안에서 끝난 응답은 접두가 잘려(`DELETE /api/chat/sessions/s1` → `DELETE /s1`)
 * 어느 API 의 실패인지 로그로 알 수 없었다(2026-12-05 대화 삭제 실패 조사).
 */
const mockWarn = jest.fn();
const mockDebug = jest.fn();
jest.mock('../utils/logger', () => ({
    createLogger: () => ({ warn: mockWarn, debug: mockDebug, info: jest.fn(), error: jest.fn() }),
}));
// 리미터·분석·CORS 는 이 테스트와 무관 — 불러올 때의 부수효과(저장소 연결 등)를 막는다
jest.mock('../middlewares/rate-limiters', () => ({}));
jest.mock('../monitoring/analytics', () => ({ getAnalyticsSystem: () => ({}) }));
jest.mock('../security/cors-policy', () => ({ isOriginAllowed: () => true }));

import express from 'express';
import request from 'supertest';
import { requestLogger, requestLogPath } from '../middlewares/index';

function makeApp() {
    const app = express();
    app.use(requestLogger);
    const sessions = express.Router();
    sessions.delete('/:sessionId', (_req, res) => { res.status(403).json({ success: false }); });
    sessions.get('/:sessionId/messages', (_req, res) => { res.json({ success: true }); });
    app.use('/api/chat/sessions', sessions);
    return app;
}

/** finish 이벤트는 응답을 다 보낸 뒤라 한 틱 흘려 준다 */
const flush = () => new Promise((r) => setImmediate(r));

describe('requestLogger — 로그 경로', () => {
    beforeEach(() => { mockWarn.mockClear(); mockDebug.mockClear(); });

    test('하위 라우터에서 끝난 4xx 도 마운트 접두가 붙은 전체 경로로 남고, 쿼리는 빠진다', async () => {
        const r = await request(makeApp()).delete('/api/chat/sessions/s1?anonSessionId=secret-anon');
        expect(r.status).toBe(403);
        await flush();
        expect(mockWarn).toHaveBeenCalledTimes(1);
        const line = String(mockWarn.mock.calls[0][0]);
        expect(line).toMatch(/^DELETE \/api\/chat\/sessions\/s1 403 \d+ms$/);
        expect(line).not.toContain('secret-anon');
    });

    test('2xx 는 debug — 경로 규칙은 같다', async () => {
        await request(makeApp()).get('/api/chat/sessions/s1/messages?x=1');
        await flush();
        expect(mockWarn).not.toHaveBeenCalled();
        expect(String(mockDebug.mock.calls[0][0])).toMatch(/^GET \/api\/chat\/sessions\/s1\/messages 200 \d+ms$/);
    });

    test('requestLogPath — originalUrl 에서 쿼리만 뗀다', () => {
        expect(requestLogPath({ originalUrl: '/api/shared-conversations/a?token=t', url: '/a?token=t' })).toBe('/api/shared-conversations/a');
        expect(requestLogPath({ originalUrl: '/api/x', url: '/x' })).toBe('/api/x');
        expect(requestLogPath({ originalUrl: '', url: '/only-url?q=1' })).toBe('/only-url');
    });
});
