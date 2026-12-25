/**
 * 비평 모델을 부르는 관리자 동작의 속도 제한 — 실제 라우터와 실제 제한기(메모리 저장소). 세 동작이 한 예산을 나눠 쓰고, 관리자마다 따로 세며, 비평 모델을 부르지 않는 판정과 다른 결정에는 걸리지 않는다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';

jest.mock('../../auth', () => ({
    requireAuth: (req: Request, _res: Response, next: NextFunction) => { req.user = { id: req.get('x-user'), role: 'admin' } as never; next(); },
    requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: async () => undefined }) }));
jest.mock('../../data/repositories/rsi-candidate-repository', () => ({
    ...jest.requireActual('../../data/repositories/rsi-candidate-repository'),
    RsiCandidateRepository: class { getForGate = async (id: string) => ({ id, manual: { 1: { critique: null }, 2: { critique: 'passed' }, 3: null }[id] }); currentStep = async () => ({ status: 'draft', step: null }); reject = async () => true; },
}));
const mockCalls = { write: jest.fn(async () => ({ id: '1', critique: 'passed' })), critique: jest.fn(async () => ({ critique: 'passed', reasons: [], missing: null, ran: true })), judge: jest.fn(async () => ({ verdict: 'hold' })) };
jest.mock('../../rsi/manual', () => ({ ...jest.requireActual('../../rsi/manual'), submitManualCandidate: () => mockCalls.write() }));
jest.mock('../../rsi/manual-critique', () => ({ ...jest.requireActual('../../rsi/manual-critique'), critiqueCandidate: () => mockCalls.critique() }));
jest.mock('../../rsi/gate-runner', () => ({ ...jest.requireActual('../../rsi/gate-runner'), judgeCandidate: () => mockCalls.judge() }));

import { RL_RSI } from '../../config/rate-limits';
import { errorHandler } from '../../utils/error-handler';
import rsiAdminRouter from '../rsi-admin.routes';

const BASE = '/api/admin/rsi/candidates';
const app = express();
app.use(express.json());
app.use('/api/admin/rsi', rsiAdminRouter);
app.use(errorHandler);

const WRITTEN = { surface: 'agent_task', kind: 'prompt', scope: { type: 'task_type', id: 'sandbox:interactive' }, text: '파일을 고치기 전에 그 파일을 먼저 읽는다', boundary: '새 파일을 만들 때', rationale: '읽지 않고 고치다가 실패한다' };
const post = async (path: string, user: string, body: object = { reason: '사유' }) => (await request(app).post(`${BASE}${path}`).set('x-user', user).send(body)).status;

it('쓰기·비평·판정을 합쳐 정한 횟수까지만 되고, 다른 관리자와 물리기는 막히지 않는다', async () => {
    for (let i = 0; i < RL_RSI.critiqueLimit; i++) {
        const [path, body, ok] = ([['', WRITTEN, 201], ['/1/critique', undefined, 200], ['/1/judge', undefined, 200]] as const)[i % 3];
        expect([i, path, await post(path, 'a', body)]).toEqual([i, path, ok]);
    }
    const called = () => Object.values(mockCalls).reduce((n, f) => n + f.mock.calls.length, 0);
    expect(called()).toBe(RL_RSI.critiqueLimit);
    expect([await post('', 'a', WRITTEN), await post('/1/critique', 'a'), await post('/1/judge', 'a')]).toEqual([429, 429, 429]);
    expect(called()).toBe(RL_RSI.critiqueLimit);
    expect([await post('/1/reject', 'a'), await post('/1/critique', 'b')]).toEqual([200, 200]);
    // 이미 비평한 후보(2)와 사이클이 낸 후보(3)의 판정은 비평 모델을 부르지 않는다
    expect([await post('/2/judge', 'a'), await post('/3/judge', 'a')]).toEqual([200, 200]);
});
