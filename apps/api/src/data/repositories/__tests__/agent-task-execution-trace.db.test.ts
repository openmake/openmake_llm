/**
 * 실행 흔적 판정(하네스 R1) — **실제 Postgres**. 체크포인트 없이 끊긴 작업을 처음부터 다시 실행해도 되는지(도구 결과·실행 중 표식·끝나지 않은 영수증)와
 * 종료 알림 보류 조건이 같은 행을 집는지 본다. TEST_DATABASE_URL(격리 시험 DB) 이 없으면 skip. 만든 행은 이 파일이 만든 id 로만 지운다.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { AgentTaskRunRepository, recoverableRestartCondition } from '../agent-task-run-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('실행 흔적 판정 (실제 Postgres, 하네스 R1)', () => {
    let pool: Pool;
    const tag = `xt-${randomUUID().slice(0, 8)}`;
    const userId = `${tag}-user`;
    const ids = { clean: `${tag}-clean`, step: `${tag}-step`, inflight: `${tag}-inflight`, receipt: `${tag}-receipt`, done: `${tag}-done` };

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 2 });
        await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')`, [userId]);
        await pool.query(
            `INSERT INTO agent_tasks (id, user_id, goal, status, error, completed_at) SELECT x, $2, 'trace fixture', 'failed', 'server restarted', NOW() FROM unnest($1::text[]) x`,
            [Object.values(ids), userId]);
        await pool.query(`INSERT INTO agent_task_steps (task_id, step_number, step_type, tool_name, content) VALUES ($1, 0, 'thinking', NULL, 'plan'), ($2, 0, 'tool_result', 'write_file', 'ok')`, [ids.clean, ids.step]);
        await pool.query(`UPDATE agent_tasks SET in_flight_tool_call_id = 'call-1' WHERE id = $1`, [ids.inflight]);
        await pool.query(
            `INSERT INTO agent_task_tool_receipts (task_id, tool_call_id, tool_name, args_hash, idempotency_key, status) VALUES ($1, 'c1', 'run', 'h', 'k1', 'started'), ($2, 'c2', 'run', 'h', 'k2', 'succeeded')`,
            [ids.receipt, ids.done]);
    });

    afterAll(async () => {
        await pool.query('DELETE FROM agent_tasks WHERE id = ANY($1::text[])', [Object.values(ids)]);
        await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        await pool.end();
    });

    it('도구 결과·실행 중 표식·영수증(끝난 것 포함)이 하나라도 있으면 흔적이 있다 — 생각 스텝만은 흔적이 아니다', async () => {
        const repo = new AgentTaskRunRepository(pool);
        expect(await repo.hasExecutionTrace(ids.clean)).toBe(false);
        expect(await repo.hasExecutionTrace(ids.done)).toBe(true);
        expect(await repo.hasExecutionTrace(ids.step)).toBe(true);
        expect(await repo.hasExecutionTrace(ids.inflight)).toBe(true);
        expect(await repo.hasExecutionTrace(ids.receipt)).toBe(true);
        expect(await repo.hasExecutionTrace(`${tag}-missing`)).toBe(true);
    });

    it('종료 알림 보류 조건도 흔적 없는 재시작 행만 집는다(체크포인트 없음)', async () => {
        const r = await pool.query<{ id: string }>(
            `SELECT id FROM agent_tasks WHERE id = ANY($1::text[]) AND ${recoverableRestartCondition('$2', true)} ORDER BY id`,
            [Object.values(ids), 600_000]);
        expect(r.rows.map((x) => x.id)).toEqual([ids.clean]);
    });
});
