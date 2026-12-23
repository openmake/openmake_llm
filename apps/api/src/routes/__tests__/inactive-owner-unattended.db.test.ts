/**
 * 비활성화한 계정의 예약과 웹훅 트리거는 새 작업을 만들지 않고, 설정은 남아 다시 활성화하면 이어진다
 * — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * 로그인한 요청은 인증 미들웨어가 계정 상태를 보지만, 예약 tick 과 웹훅 수신은 그 미들웨어를 지나지 않는다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

const CONN = process.env.TEST_DATABASE_URL;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);

let mockPool: Pool;
jest.mock('../../data/models/unified-database', () => ({
    ...jest.requireActual('../../data/models/unified-database'),
    getPool: () => mockPool,
}));
const mockDispatch = jest.fn(async (_p: { taskId: string; userId: string }) => 'started');
jest.mock('../../services/agent-task/task-queue', () => ({
    ...jest.requireActual('../../services/agent-task/task-queue'),
    dispatchAgentTask: (p: { taskId: string; userId: string }) => mockDispatch(p),
}));

import { getUnifiedDatabase } from '../../data/models/unified-database';
import { getUserManager } from '../../data/user-manager';
import { AgentTaskScheduleRepository } from '../../data/repositories/agent-task-schedule-repository';
import { AgentTaskTriggerRepository } from '../../data/repositories/agent-task-trigger-repository';
import { AgentTaskTemplateRepository } from '../../data/repositories/agent-task-template-repository';
import { triggerReceiverRouter } from '../agent-task-trigger.routes';
import { encryptToken } from '../../utils/token-crypto';
import { signTriggerPayload } from '../../services/agent-task/trigger-service';
import { runScheduleTick } from '../../services/agent-task/schedule-runner';

const describeOrSkip = CONN ? describe : describe.skip;
const INTERVAL_SEC = 3600;
const SECRET = 'trigger-secret-for-test';

describeOrSkip('비활성 계정의 무인 실행 (실제 Postgres)', () => {
    const created: string[] = [];
    const q = (sql: string, params: unknown[] = []) => mockPool.query(sql, params);
    const signUp = async (): Promise<string> => {
        const user = await getUserManager().createUser({ email: `owner-${randomUUID().slice(0, 6)}-${TAG}@example.com`, password: 'Secure@123' });
        created.push(user!.id);
        return user!.id;
    };
    const setActive = (id: string, active: boolean) => getUserManager().updateUser(id, { is_active: active });
    const tasksOf = async (userId: string) => (await q('SELECT 1 FROM agent_tasks WHERE user_id = $1', [userId])).rows.length;

    beforeAll(() => {
        mockPool = new Pool({ connectionString: CONN, max: 8 });
        // 작업 행은 같은 일회용 DB 에 실제로 만든다 — 작업이 생겼는지를 행으로 본다
        jest.spyOn(getUnifiedDatabase(), 'createAgentTask').mockImplementation(async (p) => {
            const r = await q('INSERT INTO agent_tasks (id, user_id, goal, status) VALUES ($1, $2, $3, $4)', [p.id, p.userId, p.goal, 'pending']);
            return (r.rowCount ?? 0) > 0;
        });
        jest.spyOn(getUnifiedDatabase(), 'getUserById').mockResolvedValue({ role: 'user' } as never);
    });
    beforeEach(() => mockDispatch.mockClear());
    afterAll(async () => {
        await q('DELETE FROM users WHERE id = ANY($1::text[])', [created]);
        await mockPool.end();
    });

    describe('예약', () => {
        const addSchedule = async (userId: string): Promise<string> => {
            const id = randomUUID();
            await new AgentTaskScheduleRepository(mockPool).create({
                id, userId, goal: '일일 보고', intervalSeconds: INTERVAL_SEC, maxTurns: 5, nextRunAtMs: Date.now() - 1000,
            });
            return id;
        };

        it('비활성 계정이면 작업을 만들지 않고 다음 시각으로 넘긴다 — 켜짐과 연속 실패는 그대로', async () => {
            const userId = await signUp();
            const scheduleId = await addSchedule(userId);
            await setActive(userId, false);
            await runScheduleTick();
            expect(await tasksOf(userId)).toBe(0);
            expect(mockDispatch.mock.calls.filter(([p]) => p.userId === userId)).toEqual([]);
            const s = (await new AgentTaskScheduleRepository(mockPool).get(scheduleId))!;
            expect(s).toMatchObject({ enabled: true, consecutive_failures: 0, last_task_id: null });
            expect(new Date(s.next_run_at).getTime()).toBeGreaterThan(Date.now());
        });

        it('다시 활성화하면 다음 발화부터 실행한다', async () => {
            const userId = await signUp();
            const scheduleId = await addSchedule(userId);
            await setActive(userId, false);
            await runScheduleTick();
            await setActive(userId, true);
            await q("UPDATE agent_task_schedules SET next_run_at = NOW() - INTERVAL '1 second' WHERE id = $1", [scheduleId]);
            await runScheduleTick();
            expect(await tasksOf(userId)).toBe(1);
        });
    });

    describe('웹훅 트리거', () => {
        const app = express();
        app.use('/api/triggers', express.raw({ type: () => true }));
        app.use('/api/triggers', triggerReceiverRouter);
        app.use((err: { statusCode?: number; code?: string }, _req: Request, res: Response, _next: NextFunction) => {
            res.status(err.statusCode ?? 500).json({ code: err.code });
        });
        const addTrigger = async (userId: string): Promise<string> => {
            const [id, templateId] = [randomUUID(), randomUUID()];
            await new AgentTaskTemplateRepository(mockPool).create({ id: templateId, userId, name: '배포 알림', goalTemplate: '배포를 정리한다', maxTurns: 5 });
            await new AgentTaskTriggerRepository(mockPool).create({ id, userId, templateId, name: '배포', secretEncrypted: encryptToken(SECRET), approvalPolicy: 'all' });
            return id;
        };
        const deliver = (id: string, secret = SECRET) => {
            const [body, ts] = [JSON.stringify({ event: 'push' }), String(Math.floor(Date.now() / 1000))];
            return request(app).post(`/api/triggers/${id}`).set('X-Openmake-Timestamp', ts).set('X-Openmake-Delivery', 'd-1')
                .set('X-Openmake-Signature', signTriggerPayload(secret, ts, Buffer.from(body))).send(body);
        };

        it('비활성 계정이면 서명이 맞아도 꺼진 트리거와 같은 401 이고, 실패로 세지 않는다', async () => {
            const userId = await signUp();
            const id = await addTrigger(userId);
            await setActive(userId, false);
            const res = await deliver(id);
            expect([res.status, res.body.code]).toEqual([401, 'TRIGGER_SIGNATURE_INVALID']);
            expect(await tasksOf(userId)).toBe(0);
            expect(await new AgentTaskTriggerRepository(mockPool).get(id)).toMatchObject({ enabled: true, consecutive_failures: 0, last_delivery_id: null });
        });

        it('다시 활성화하면 같은 전달을 다시 받아 실행한다', async () => {
            const userId = await signUp();
            const id = await addTrigger(userId);
            await setActive(userId, false);
            await deliver(id);
            await setActive(userId, true);
            expect((await deliver(id)).status).toBe(202);
            expect(await tasksOf(userId)).toBe(1);
        });
    });
});
