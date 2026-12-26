/**
 * agents.routes — 분석 라우트 관리자 전용(인증 보강, 2026-11-07 점검), 단건 조회는 시스템 에이전트만.
 */
import express from 'express';
import request from 'supertest';

type TestReq = { headers: Record<string, string | undefined>; user?: unknown };
type TestRes = { status: (n: number) => { json: (b: unknown) => void } };
const userFrom = (req: TestReq) => ({ id: req.headers['x-test-user'], role: req.headers['x-test-role'] ?? 'user' });

jest.mock('../../auth', () => ({
    optionalAuth: (req: TestReq, _res: TestRes, next: () => void) => {
        if (req.headers['x-test-user']) req.user = userFrom(req);
        next();
    },
    requireAuth: (req: TestReq, res: TestRes, next: () => void) => {
        if (!req.headers['x-test-user']) { res.status(401).json({}); return; }
        req.user = userFrom(req);
        next();
    },
    requireAdmin: (req: TestReq & { user?: { role?: string } }, res: TestRes, next: () => void) => {
        if (!req.user) { res.status(401).json({}); return; }
        if (req.user.role !== 'admin') { res.status(403).json({}); return; }
        next();
    },
}));

jest.mock('../../agents', () => ({
    getAllAgents: () => [],
    getAgentById: (id: string) => (id === 'sys-agent' ? { id: 'sys-agent', name: '시스템' } : undefined),
    getAgentCategories: () => ({}),
    getAgentStats: () => ({}),
}));

jest.mock('../../agents/learning', () => ({
    getAgentLearningSystem: () => ({
        getOverallStats: () => ({ total: 0 }),
        calculateQualityScore: () => ({ score: 1 }),
        analyzeFailurePatterns: () => ({ patterns: [] }),
        suggestPromptImprovements: () => ({ suggestions: [] }),
        collectFeedback: async ({ userId }: { userId?: string }) => (userId === 'collection-off' ? null : { feedbackId: 'fb_1' }),
    }),
}));

// 라우트가 DB 를 읽지 않는다는 것을 고정한다 — 풀을 꺼내기만 해도 시험이 실패한다.
const getPool = jest.fn(() => { throw new Error('agents.routes 는 DB 를 읽지 않는다'); });
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool }), getPool }));

import agentsRouter from '../../routes/agents.routes';

const ADMIN_GETS = [
    '/api/agents/feedback/stats',
    '/api/agents/a1/quality',
    '/api/agents/a1/failures',
    '/api/agents/a1/improvements',
];

describe('agents.routes 인증·권한', () => {
    let app: express.Express;

    beforeAll(() => {
        app = express();
        app.use(express.json());
        app.use('/api/agents', agentsRouter);
    });

    test('저장하지 않은 피드백을 저장했다고 답하지 않는다', async () => {
        const send = (user: string) => request(app).post('/api/agents/a1/feedback').set('x-test-user', user).send({ rating: 1, query: 'q', response: 'r' });
        const kept = await send('u1');
        expect([kept.status, kept.body.data]).toEqual([201, { feedbackId: 'fb_1' }]);
        const dropped = await send('collection-off');
        expect([dropped.status, dropped.body.data]).toEqual([200, { recorded: false }]);
    });

    describe.each(ADMIN_GETS)('GET %s', (url) => {
        test('비인증 → 401', async () => {
            expect((await request(app).get(url)).status).toBe(401);
        });
        test('일반 사용자 → 403', async () => {
            expect((await request(app).get(url).set('x-test-user', 'u1')).status).toBe(403);
        });
        test('관리자 → 200', async () => {
            expect((await request(app).get(url).set('x-test-user', 'adm').set('x-test-role', 'admin')).status).toBe(200);
        });
    });

    // 목록·분류·통계 조회는 로그인 필수(인증 보강, 2026-11-08 점검).
    describe.each(['/api/agents', '/api/agents/categories', '/api/agents/stats'])('GET %s', (url) => {
        test('비인증 → 401', async () => {
            expect((await request(app).get(url)).status).toBe(401);
        });
        test('일반 사용자 → 200', async () => {
            const res = await request(app).get(url).set('x-test-user', 'u1');
            expect(res.status).toBe(200);
            expect(res.body.success).toBe(true);
        });
    });

    // A/B 테스트 라우트는 결과를 기록하는 곳이 없어 늘 0 이라 지웠다 — 관리자에게도 없다.
    test('A/B 테스트 라우트는 없다 (관리자도 404)', async () => {
        const admin = (r: request.Test) => r.set('x-test-user', 'adm').set('x-test-role', 'admin');
        expect((await admin(request(app).post('/api/agents/abtest/start')).send({ agentA: 'a', agentB: 'b' })).status).toBe(404);
        expect((await admin(request(app).get('/api/agents/abtest'))).status).toBe(404);
        expect((await admin(request(app).get('/api/agents/abtest/t1'))).status).toBe(404);
    });

    // 옛 custom_agents 표는 쓰는 곳이 없어(0행) 읽지 않는다 — 시스템 에이전트에 없는 id 는 누구에게나 404.
    describe('GET /:id', () => {
        test('시스템 에이전트는 비인증도 200', async () => {
            const res = await request(app).get('/api/agents/sys-agent');
            expect(res.status).toBe(200);
            expect(res.body.data.id).toBe('sys-agent');
        });
        test('시스템 에이전트에 없는 id 는 관리자도 404 이고 DB 를 읽지 않는다', async () => {
            expect((await request(app).get('/api/agents/owned-agent')).status).toBe(404);
            expect((await request(app).get('/api/agents/owned-agent').set('x-test-user', 'u2')).status).toBe(404);
            expect((await request(app).get('/api/agents/owned-agent').set('x-test-user', 'adm').set('x-test-role', 'admin')).status).toBe(404);
            expect(getPool).not.toHaveBeenCalled();
        });
    });
});
