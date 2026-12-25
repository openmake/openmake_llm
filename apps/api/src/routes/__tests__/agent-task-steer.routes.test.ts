/** 실행 중 지시 — 쌓인 지시가 너무 많으면 429 이고, error.code 도 429 의 것(RATE_LIMITED)이다. 전에는 BAD_REQUEST 였다 */
const steeredTask = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getAgentTask: steeredTask }), getPool: () => ({}) }));
jest.mock('../../auth/ownership', () => ({ assertResourceOwnerOrAdmin: jest.fn() }));

import express from 'express';
import request from 'supertest';
import router from '../agent-task.routes';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';

/** 인증 뒤의 처리기만 건다 — 인증은 다른 시험이 본다 */
const layer = (router as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: express.RequestHandler }> } }> }).stack.find((l) => l.route?.path === '/:taskId/steer')!;
const app = express().use(express.json(), (req, _res, next) => { Object.assign(req, { user: { id: 'u1', role: 'user' } }); next(); }).post('/:taskId/steer', layer.route!.stack.at(-1)!.handle);
const steer = () => request(app).post('/t-steer/steer').send({ message: '표로 정리해 줘' });

it('받을 수 있는 만큼 받고, 넘으면 429 RATE_LIMITED', async () => {
    steeredTask.mockResolvedValue({ id: 't-steer', user_id: 'u1', status: 'running' });
    for (let i = 0; i < AGENT_TASK_LIMITS.STEERING_MAX_PENDING; i++) expect((await steer()).status).toBe(200);
    const res = await steer();
    expect(res.status).toBe(429);
    expect(res.body.error).toEqual({ code: 'RATE_LIMITED', message: '대기 중인 지시가 너무 많습니다. 반영된 후 다시 시도하세요.', details: { reason: 'TASK_INSTRUCTIONS_FULL' } });
});
