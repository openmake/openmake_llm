/**
 * 주차 목록 사유 거르기·커서(하네스 A3)·진행 없는 모델 대기 시간(A4)·조건부 만료(A2) — **실제 Postgres**.
 * TEST_DATABASE_URL(격리 시험 DB) 이 없으면 skip. 만든 사용자·작업은 이 파일이 만든 id 로만 지운다.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { AgentTaskRepository } from '../agent-task-repository';
import { AGENT_TASK_MODEL_WAIT_REASON, AGENT_TASK_PARKED_REASON } from '../../../config/agent-task-park-reasons';
import { listParkedTasksPaged } from '../../../services/agent-task/parked-pages';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('주차 목록·조건부 만료 (실제 Postgres, 하네스 A2·A3·A4)', () => {
    let pool: Pool;
    const tag = `pk-${randomUUID().slice(0, 8)}`;
    const userId = `${tag}-user`;
    const taskIds: string[] = [];

    /** paused 작업 n 개 + 주차 표식. updated_at 은 모두 같은 시각(같은 시각의 커서 경계를 본다). */
    async function seed(prefix: string, n: number, reason: string, updatedAt = '2001-01-01T00:00:00Z'): Promise<string[]> {
        const ids = Array.from({ length: n }, (_, g) => `${tag}-${prefix}-${String(g).padStart(4, '0')}`);
        taskIds.push(...ids);
        await pool.query(
            `INSERT INTO agent_tasks (id, user_id, goal, status, updated_at) SELECT x, $2, 'park fixture', 'paused', $3::timestamptz FROM unnest($1::text[]) x`,
            [ids, userId, updatedAt]);
        await pool.query(
            `INSERT INTO agent_task_events (task_id, from_status, to_status, reason) SELECT x, 'paused', 'paused', $2 FROM unnest($1::text[]) x`,
            [ids, reason]);
        return ids;
    }

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 2 });
        await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')`, [userId]);
    });

    afterAll(async () => {
        if (taskIds.length) await pool.query('DELETE FROM agent_tasks WHERE id = ANY($1::text[])', [taskIds]);
        await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        await pool.end();
    });

    it('A3 — 앞에 다른 사유 201건이 있어도 사유로 거른 조회에는 모델 대기 작업이 나온다(종전 200건 목록에는 빠진다)', async () => {
        await seed('hitl', 201, AGENT_TASK_PARKED_REASON, '1990-01-01T00:00:00Z');
        const [mw] = await seed('mw', 1, AGENT_TASK_MODEL_WAIT_REASON, '1990-01-02T00:00:00Z');
        const repo = new AgentTaskRepository(pool);
        const legacy = (await repo.listParkedTasks(200)).map((r) => r.id);
        expect(legacy).not.toContain(mw);
        const filtered = await listParkedTasksPaged(repo, { reason: AGENT_TASK_MODEL_WAIT_REASON });
        expect(filtered.map((r) => r.id)).toContain(mw);
        expect(filtered.every((r) => r.reason === AGENT_TASK_MODEL_WAIT_REASON)).toBe(true);
    });

    it('A3 — 같은 updated_at 250건을 쪽 크기 100 으로 넘겨도 빠짐·겹침 없이 한 번씩', async () => {
        const ids = await seed('same', 250, AGENT_TASK_PARKED_REASON, '1991-01-01T00:00:00.123456Z');
        const rows = await listParkedTasksPaged(new AgentTaskRepository(pool), { pageSize: 100, maxRows: 100_000 });
        const mine = rows.map((r) => r.id).filter((id) => id.startsWith(`${tag}-same-`));
        expect(mine.sort()).toEqual([...ids].sort());
    });

    it('A2 — 표식이 그대로면 만료, 재개 뒤 다시 대기(표식 바뀜)·재개(pending)면 0행', async () => {
        const repo = new AgentTaskRepository(pool);
        const [a, b, c] = await seed('exp', 3, AGENT_TASK_MODEL_WAIT_REASON);
        const listed = await repo.listParkedTasks(100_000, { reason: AGENT_TASK_MODEL_WAIT_REASON });
        const ev = (id: string) => listed.find((r) => r.id === id)?.park_event_id;
        // b: 재개 → 같은 턴에서 다시 대기(새 표식) / c: 재개되어 pending
        await pool.query(`INSERT INTO agent_task_events (task_id, from_status, to_status, reason) VALUES ($1, 'paused', 'paused', $2)`, [b, AGENT_TASK_MODEL_WAIT_REASON]);
        expect(await repo.claimParkedTask(c)).toBe(true);
        const fail = (id: string) => repo.failParkedTask(id, { parkEventId: ev(id), reason: AGENT_TASK_MODEL_WAIT_REASON, error: 'model_wait_expired' });
        expect(await fail(a)).toBe(true);
        expect(await fail(b)).toBe(false);
        expect(await fail(c)).toBe(false);
        const st = await pool.query<{ id: string; status: string; error: string | null; terminal_notify_pending: boolean }>(
            'SELECT id, status, error, terminal_notify_pending FROM agent_tasks WHERE id = ANY($1::text[]) ORDER BY id', [[a, b, c]]);
        expect(st.rows.map((r) => [r.status, r.error])).toEqual([['failed', 'model_wait_expired'], ['paused', null], ['pending', null]]);
        expect(st.rows[0].terminal_notify_pending).toBe(true);
    });

    it('A4 — 진행 없이 재대기하면 첫 대기부터, 턴 체크포인트가 생기면 그 뒤 대기부터 잰다', async () => {
        const repo = new AgentTaskRepository(pool);
        const [noProgress, progressed] = await seed('mwt', 2, AGENT_TASK_MODEL_WAIT_REASON);
        for (const id of [noProgress, progressed]) {
            await pool.query(`UPDATE agent_task_events SET created_at = NOW() - interval '50 minutes' WHERE task_id = $1`, [id]);
            await pool.query(`INSERT INTO agent_task_events (task_id, from_status, to_status, reason, created_at) VALUES ($1, 'paused', 'pending', 'hitl_park_resume', NOW() - interval '20 minutes')`, [id]);
            await pool.query(`INSERT INTO agent_task_events (task_id, from_status, to_status, reason, created_at) VALUES ($1, 'paused', 'paused', $2, NOW() - interval '1 minute')`, [id, AGENT_TASK_MODEL_WAIT_REASON]);
        }
        await pool.query(`INSERT INTO agent_task_checkpoints (task_id, turn, conversation, created_at) VALUES ($1, 1, '[]'::jsonb, NOW() - interval '10 minutes')`, [progressed]);
        const rows = await repo.listParkedTasks(100_000, { reason: AGENT_TASK_MODEL_WAIT_REASON });
        const total = (id: string) => Number(rows.find((r) => r.id === id)?.model_wait_total_ms);
        const waited = (id: string) => Number(rows.find((r) => r.id === id)?.waited_ms);
        expect(waited(noProgress)).toBeLessThan(5 * 60_000);
        expect(total(noProgress)).toBeGreaterThanOrEqual(49 * 60_000);
        expect(total(progressed)).toBeLessThan(5 * 60_000);
    });

    it('approval arrival and re-parking prevent stale expiry; only the expired approval is closed', async () => {
        const repo = new AgentTaskRepository(pool);
        const [old, live, decided, moved] = await seed('approval', 4, AGENT_TASK_PARKED_REASON);
        const rows = await repo.listParkedTasks(100_000, { reason: AGENT_TASK_PARKED_REASON });
        const expire = (id: string) => repo.failParkedTask(id, {
            reason: AGENT_TASK_PARKED_REASON, error: 'hitl_park_expired',
            parkEventId: rows.find(r => r.id === id)!.park_event_id,
        });
        for (const id of [old, live, decided]) {
            await pool.query(`INSERT INTO agent_task_approvals
                (approval_id,task_id,user_id,tool_name,args_hash,status,expires_at,decided_at)
                VALUES ($1,$2,$3,'shell','h',$4,NOW() + $5::interval,$6)`,
                [id+'-ap', id, userId, id === decided ? 'approved' : 'pending',
                    id === live ? '1 hour' : '-1 hour', id === decided ? new Date() : null]);
        }
        await repo.markParked(moved);
        for (const id of [live, decided, moved]) expect(await expire(id)).toBe(false);
        expect(await expire(old)).toBe(true);
        expect((await pool.query('SELECT status FROM agent_task_approvals WHERE task_id=$1', [old])).rows[0].status).toBe('expired');
    });
});
