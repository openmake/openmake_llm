/**
 * 장기 실행 안내(GET /api/agent-tasks/long-running/options) 응답 계약 — 작성창의 "장시간 실행" 토글이 읽는다.
 * 실제 라우터(agent-task.routes.ts 마운트 순서 그대로)로 불러 GET /:taskId 가 이 경로를 작업 id 로 가로채지 않는지도 본다.
 * 무DB — 인증·DB·서비스 mock.
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';
import { expectContract } from './contract-validator';

const lr = { ENABLED: true, DEFAULT_MS: 8 * 3_600_000, MAX_MS: 24 * 3_600_000, DEFAULT_TOKENS: 5_000_000, MAX_TOKENS: 20_000_000, DEFAULT_SEGMENTS: 12, MAX_SEGMENTS: 48 };
jest.mock('../../config/agent-task-long-running', () => ({ AGENT_TASK_LONG_RUNNING: lr }));
jest.mock('../../middlewares/api-key-auth', () => ({
    requireScope: () => (_req: Request, _res: Response, next: NextFunction) => next(),
    requireAuthOrApiKeyScope: () => (req: Request, _res: Response, next: NextFunction) => {
        req.user = { id: 'u1', email: 'user@example.com', role: 'user', created_at: '2026-12-16T00:00:00.000Z', is_active: true } as never;
        next();
    },
}));
const getAgentTask = jest.fn();
jest.mock('../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ getAgentTask }),
    getPool: () => ({}),
}));

import router from '../../routes/agent-task.routes';

describe('장기 실행 안내 응답 계약', () => {
    const app = express();
    app.use(express.json());
    app.use('/api/agent-tasks', router);

    afterEach(() => { lr.ENABLED = true; });

    test('켜져 있으면 200 + 기본 예산(서버 설정 값)', async () => {
        const r = await request(app).get('/api/agent-tasks/long-running/options');
        expect(r.status).toBe(200);
        expect(r.body.data).toEqual({ enabled: true, defaults: { maxDurationMs: 8 * 3_600_000, maxTotalTokens: 5_000_000, maxSegments: 12 } });
        expect(getAgentTask).not.toHaveBeenCalled(); // 작업 조회(GET /:taskId)로 가지 않았다
        expectContract('/api/agent-tasks/long-running/options', 'get', '200', r.body);
    });

    test('꺼져 있으면 200 + enabled:false 만', async () => {
        lr.ENABLED = false;
        const r = await request(app).get('/api/agent-tasks/long-running/options');
        expect(r.status).toBe(200);
        expect(r.body.data).toEqual({ enabled: false });
        expectContract('/api/agent-tasks/long-running/options', 'get', '200', r.body);
    });
});
