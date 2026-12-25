/** 리서치 라우트의 거절 — 없는 세션과 이미 도는 리서치는 글과 함께 까닭 코드를 준다 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';

const db = { getResearchSession: jest.fn(), deleteResearchSession: jest.fn(), updateResearchSession: jest.fn() };
const mockCreateService = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => db, getPool: jest.fn() }));
jest.mock('../../../auth', () => ({ requireAuth: (req: Request, _res: Response, next: NextFunction) => { Object.assign(req, { user: { id: 'u1', role: 'user' } }); next(); } }));
jest.mock('../service', () => ({ createDeepResearchService: () => mockCreateService() }));

import router from '../routes';
import { errorHandler } from '../../../utils/error-handler';

const app = express().use(express.json()).use('/api/research', router).use(errorHandler);
const NOT_FOUND = { code: 'NOT_FOUND', message: '리서치 세션을 찾을 수 없습니다.', details: { reason: 'RESEARCH_SESSION_NOT_FOUND' } };

beforeEach(() => { for (const mock of [...Object.values(db), mockCreateService]) mock.mockReset(); });

it.each([
    ['get', '/api/research/sessions/r1', undefined],
    ['put', '/api/research/sessions/r1', { status: 'pending' }],
    ['get', '/api/research/sessions/r1/steps', undefined],
    ['post', '/api/research/sessions/r1/steps', { stepNumber: 1, stepType: 'search' }],
    ['post', '/api/research/sessions/r1/execute', {}],
    ['post', '/api/research/sessions/r1/cancel', {}],
    ['delete', '/api/research/sessions/r1', undefined],
] as const)('없는 세션 — %s %s', async (method, path, body) => {
    db.getResearchSession.mockResolvedValue(undefined);
    const res = await request(app)[method](path).send(body);
    expect([res.status, res.body.error]).toEqual([404, NOT_FOUND]);
    expect(db.deleteResearchSession).not.toHaveBeenCalled();
});

it('이미 도는 리서치는 다시 시작하지 않는다', async () => {
    db.getResearchSession.mockResolvedValue({ id: 'r1', user_id: 'u1', status: 'running', topic: 't', depth: 'standard' });
    const res = await request(app).post('/api/research/sessions/r1/execute').send({});
    expect([res.status, res.body.error]).toEqual([400, { code: 'BAD_REQUEST', message: '이미 실행 중인 리서치입니다.', details: { reason: 'RESEARCH_ALREADY_RUNNING' } }]);
    expect(mockCreateService).not.toHaveBeenCalled();
});

it('남의 리서치는 권한 없음 — 접근 판정의 코드', async () => {
    db.getResearchSession.mockResolvedValue({ id: 'r1', user_id: 'other', status: 'pending', topic: 't', depth: 'standard' });
    const res = await request(app).get('/api/research/sessions/r1');
    expect(res.status).toBe(403);
    expect(res.body.error.details).toEqual({ reason: 'ACCESS_DENIED' });
});
