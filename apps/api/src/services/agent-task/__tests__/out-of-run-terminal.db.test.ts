/**
 * 실행 밖 종료의 예약 결과 반영 — **실제 Postgres** 회귀. 저장소의 조건부 전이(failParkedTask·claimParkedTask·failRecoveryLimit)와
 * 결과 반영(applyScheduleRunOutcome)·종료 알림 표식 정리를 진짜 SQL 로 돌린다. 푸시·화면 이벤트만 대역이다.
 *  ① 모델 대기 만료 → 예약의 연속 실패 +1·실패 서명, 재실행 없음, 알림 한 번, 표식 정리(주기 점검이 다시 가져가지 않는다)
 *  ② 같은 주차를 다시 만료해도(다음 스윕) 0행이라 두 번 반영하지 않는다
 *  ③ 재개가 먼저 잡았으면(claimParkedTask) 만료가 0행 — 예약도 표식도 그대로(재개된 실행의 종료가 반영한다)
 *  ④ 예약이 아닌 작업 — 표식이 그대로 남아 주기 점검이 종전대로 알린다
 *  ⑤ 복구 상한(중단 분류) — 예약의 실패로 세지 않고 알린다
 *
 * TEST_DATABASE_URL(격리 시험 DB) 이 없으면 skip — 이 파일은 코어 스키마(db/init + db/migrations)를 그 DB 에 적용한다.
 */
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

let currentPool: Pool;
const sendPush = jest.fn(async (_u: string, _p: unknown) => undefined);
jest.mock('../../PushService', () => ({ getPushService: () => ({ sendPush: (u: string, p: unknown) => sendPush(u, p) }) }));
jest.mock('../../../utils/event-bus', () => ({ emitAgentTaskProgress: jest.fn() }));
jest.mock('../../../data/models/unified-database', () => {
    const { AgentTaskRepository: Repo } = jest.requireActual('../../../data/repositories/agent-task-repository');
    return { getPool: () => currentPool, getUnifiedDatabase: () => ({ getAgentTask: (id: string) => new Repo(currentPool).getAgentTask(id) }) };
});

import { MigrationRunner } from '../../../data/migrations/runner';
import { AgentTaskRepository } from '../../../data/repositories/agent-task-repository';
import { AgentTaskRunRepository } from '../../../data/repositories/agent-task-run-repository';
import { AGENT_TASK_MODEL_WAIT_REASON } from '../../../config/agent-task-park-reasons';
import { AGENT_TASK_TERMINAL_NOTIFY } from '../../../config/runtime-limits';
import { endTaskOutOfRun } from '../out-of-run-terminal';
import { failureSignature } from '../schedule-outcome';

const DB_DIR = path.resolve(__dirname, '../../../../../../db');
/** 아무 일도 없어야 하는 경우용 — 뒤늦은 반영이 있으면 드러나게 잠깐 둔다 */
const settle = () => new Promise((r) => setTimeout(r, 50));

describeOrSkip('실행 밖 종료의 예약 결과 반영 (실제 Postgres)', () => {
    let pool: Pool;
    const userIds: string[] = [];

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 4 });
        pool.on('error', () => undefined);
        const has = await pool.query(`SELECT to_regclass('public.agent_tasks') AS t`);
        if (!has.rows[0].t) {
            await pool.query(fs.readFileSync(path.join(DB_DIR, 'init/001-extensions.sql'), 'utf8'));
            await pool.query(fs.readFileSync(path.join(DB_DIR, 'init/002-schema.sql'), 'utf8'));
        }
        await new MigrationRunner(pool, { dir: path.join(DB_DIR, 'migrations') }).applyPending();
        currentPool = pool;
    }, 120_000);

    afterAll(async () => {
        // 이 파일이 만든 사용자로만 지운다(작업·이벤트는 FK CASCADE). 예약은 사용자 FK 가 없을 수 있어 따로 지운다
        if (pool && userIds.length) {
            await pool.query('DELETE FROM agent_task_schedules WHERE user_id = ANY($1::text[])', [userIds]);
            await pool.query('DELETE FROM users WHERE id = ANY($1::text[])', [userIds]);
        }
        await pool?.end();
    });

    beforeEach(() => { sendPush.mockClear(); });

    async function seedUser(): Promise<string> {
        const userId = `oort-${randomUUID()}`;
        userIds.push(userId);
        await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')`, [userId]);
        return userId;
    }

    /** 예약(연속 실패 1회) + 그 예약이 만든 작업. status 의 작업을 만들고, 주차면 표식을 남긴다 */
    async function seed(p: { status: string; parkReason?: string; schedule?: boolean; totalTokens?: number }): Promise<{ userId: string; taskId: string; scheduleId: string | null }> {
        const userId = await seedUser();
        const taskId = randomUUID();
        const scheduleId = p.schedule === false ? null : `s-${randomUUID()}`;
        if (scheduleId) {
            await pool.query(
                `INSERT INTO agent_task_schedules (id, user_id, goal, interval_seconds, max_turns, next_run_at, enabled, consecutive_failures, last_task_id)
                 VALUES ($1, $2, '매일 리포트', 86400, 8, NOW() + INTERVAL '1 day', TRUE, 1, $3)`, [scheduleId, userId, taskId]);
        }
        await pool.query(
            `INSERT INTO agent_tasks (id, user_id, goal, status, max_turns, schedule_id, unattended_origin, total_tokens)
             VALUES ($1, $2, '매일 리포트', $3, 8, $4, $5, $6)`,
            [taskId, userId, p.status, scheduleId, scheduleId ? 'schedule' : null, p.totalTokens ?? 0]);
        if (p.parkReason) await new AgentTaskRepository(pool).markParked(taskId, p.parkReason);
        return { userId, taskId, scheduleId };
    }

    const scheduleRow = async (id: string) => (await pool.query(
        `SELECT consecutive_failures, last_failure_signature, retry_at, enabled FROM agent_task_schedules WHERE id = $1`, [id])).rows[0];
    const taskRow = async (id: string) => (await pool.query(`SELECT status, error, terminal_notify_pending FROM agent_tasks WHERE id = $1`, [id])).rows[0];
    /** 종료 알림과 표식 정리는 뒤에서 돈다 — 고정 시간이 아니라 표식이 지워질 때까지 기다린다(최대 5초) */
    const notified = async (taskId: string) => {
        for (let i = 0; i < 250 && (await taskRow(taskId)).terminal_notify_pending; i++) await new Promise((r) => setTimeout(r, 20));
    };
    const expireModelWait = (taskId: string) => endTaskOutOfRun(taskId, () => new AgentTaskRepository(pool).failParkedTask(taskId, {
        reason: AGENT_TASK_MODEL_WAIT_REASON, error: 'model_wait_expired',
    }));
    /** 주기 점검이 지금 가져갈 표식 — 유예 없이 본다 */
    const sweepClaims = async (taskId: string) => (await new AgentTaskRepository(pool).claimPendingTerminalNotifications({
        graceMs: 0, windowMs: AGENT_TASK_TERMINAL_NOTIFY.WINDOW_MS, limit: 500, recoveryHoldMs: 0,
    })).filter((r) => r.id === taskId).length;

    it('① 모델 대기 만료 — 연속 실패 +1·실패 서명, 재실행 없음, 알림 한 번, 표식을 지워 주기 점검이 다시 보내지 않는다', async () => {
        const { userId, taskId, scheduleId } = await seed({ status: 'paused', parkReason: AGENT_TASK_MODEL_WAIT_REASON, totalTokens: 0 });
        await expect(expireModelWait(taskId)).resolves.toBe(true);
        await notified(taskId);
        expect(await taskRow(taskId)).toMatchObject({ status: 'failed', error: 'model_wait_expired', terminal_notify_pending: false });
        expect(await scheduleRow(scheduleId!)).toMatchObject({ consecutive_failures: 2, last_failure_signature: failureSignature('model_wait_expired'), retry_at: null, enabled: true });
        expect(sendPush).toHaveBeenCalledTimes(1);
        expect(sendPush).toHaveBeenCalledWith(userId, expect.objectContaining({ body: expect.stringContaining('실패') }));
        expect(await sweepClaims(taskId)).toBe(0);

        // ② 다음 스윕이 같은 작업을 다시 만료하려 해도 0행 — 두 번 반영하지 않는다
        await expect(expireModelWait(taskId)).resolves.toBe(false);
        await settle();
        expect((await scheduleRow(scheduleId!)).consecutive_failures).toBe(2);
        expect(sendPush).toHaveBeenCalledTimes(1);
    });

    it('③ 재개가 먼저 잡았으면 만료가 0행 — 예약도 표식도 건드리지 않는다(재개된 실행의 종료가 반영한다)', async () => {
        const { taskId, scheduleId } = await seed({ status: 'paused', parkReason: AGENT_TASK_MODEL_WAIT_REASON });
        await expect(new AgentTaskRepository(pool).claimParkedTask(taskId)).resolves.toBe(true);
        await expect(expireModelWait(taskId)).resolves.toBe(false);
        await settle();
        expect((await taskRow(taskId)).status).toBe('pending');
        expect(await scheduleRow(scheduleId!)).toMatchObject({ consecutive_failures: 1, last_failure_signature: null });
        expect(sendPush).not.toHaveBeenCalled();
    });

    it('④ 예약이 아닌 작업 — 만료는 그대로 쓰고 표식을 남긴다(주기 점검이 종전대로 알린다)', async () => {
        const { taskId } = await seed({ status: 'paused', parkReason: AGENT_TASK_MODEL_WAIT_REASON, schedule: false });
        await expect(expireModelWait(taskId)).resolves.toBe(true);
        await settle();
        expect(await taskRow(taskId)).toMatchObject({ status: 'failed', terminal_notify_pending: true });
        expect(sendPush).not.toHaveBeenCalled();
        expect(await sweepClaims(taskId)).toBe(1);
    });

    it('⑤ 복구 상한(중단 분류) — 예약의 실패로 세지 않고 알린다, 표식 정리', async () => {
        const { userId, taskId, scheduleId } = await seed({ status: 'running', totalTokens: 900 });
        await expect(endTaskOutOfRun(taskId, () => new AgentTaskRunRepository(pool).failRecoveryLimit(taskId, 'running'))).resolves.toBe(true);
        await notified(taskId);
        expect(await taskRow(taskId)).toMatchObject({ status: 'failed', error: 'recovery_limit', terminal_notify_pending: false });
        expect(await scheduleRow(scheduleId!)).toMatchObject({ consecutive_failures: 1, last_failure_signature: null });
        expect(sendPush).toHaveBeenCalledTimes(1);
        expect(sendPush).toHaveBeenCalledWith(userId, expect.objectContaining({ body: expect.stringContaining('실패') }));
        expect(await sweepClaims(taskId)).toBe(0);
    });
});
