/**
 * 서버의 복구·주차 스윕·부팅 마킹이 평가의 작업을 건드리지 않는다 — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 * 평가는 서버와 다른 프로세스가 돌린다. 강제로 끝난 뒤 서버가 이어 돌리면 봉인 과제가 한 번 더 돌고, 재는 쪽은 그것을 모른다.
 */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AGENT_TASK_MODEL_WAIT_REASON, AGENT_TASK_PARKED_REASON } from '../../../config/agent-task-park-reasons';
import { evalTaskKey } from '../../../config/evaluation-run';
import { failInterruptedWork } from '../../models/interrupted-work';
import { initSchema } from '../../models/schema-initializer';
import { AgentTaskLeaseRepository } from '../agent-task-lease-repository';
import { AgentTaskRepository } from '../agent-task-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const TAG = randomUUID().slice(0, 8);

describeOrSkip('평가의 작업과 서버의 복구', () => {
    let pool: Pool;
    const id = (name: string) => `${TAG}-${name}`;
    /** key 가 null 이면 사용자의 작업이다 */
    const add = (name: string, key: string | null, over: { status?: string; error?: string } = {}) => pool.query(
        `INSERT INTO agent_tasks (id, goal, status, error, completed_at, create_idempotency_key, lease_owner, lease_until)
         VALUES ($1, 'g', $2, $3, CASE WHEN $3::text IS NULL THEN NULL ELSE NOW() END, $4, 'gone', NOW() - INTERVAL '1 minute')`,
        [id(name), over.status ?? 'running', over.error ?? null, key]);
    const mine = (rows: Array<{ id: string }>) => rows.map((r) => r.id).filter((x) => x.startsWith(TAG)).sort();

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN });
        await add('user', null);
        await add('user-key', `client-${TAG}`);
        await add('user-stopped', null, { status: 'failed', error: 'server restarted' });
        await add('eval', evalTaskKey(id('eval')));
        await add('eval-queued', evalTaskKey(id('eval-queued')), { status: 'queued' });
        await add('eval-stopped', evalTaskKey(id('eval-stopped')), { status: 'failed', error: 'server restarted' });
    });
    afterAll(async () => {
        await pool.query('DELETE FROM agent_tasks WHERE id LIKE $1', [`${TAG}-%`]);
        await pool.end();
    });

    it('소유권이 지난 작업에서 사용자의 것만 고른다', async () => {
        expect(mine(await new AgentTaskLeaseRepository(pool).listExpiredLeaseTasks())).toEqual([id('user'), id('user-key')]);
    });

    it('부팅 때 끊긴 작업에서도 사용자의 것만 고른다 — 소유권을 주든 안 주든', async () => {
        const repo = new AgentTaskRepository(pool);
        const users = [id('user'), id('user-key'), id('user-stopped')];
        expect(mine(await repo.getInterruptedAgentTasks(60_000))).toEqual(users);
        expect(mine(await repo.getInterruptedAgentTasks(60_000, 'me'))).toEqual(users);
    });

    it.each([AGENT_TASK_MODEL_WAIT_REASON, AGENT_TASK_PARKED_REASON])('멈춰 둔 작업(%s)에서도 사용자의 것만 고른다 — 스윕이 이어 돌리거나 만료시킨다', async (reason) => {
        const repo = new AgentTaskRepository(pool);
        for (const [name, key] of [[`parked-${reason}`, null], [`eval-parked-${reason}`, evalTaskKey(id('p'))]] as const) {
            await add(name, key, { status: 'paused' });
            await repo.markParked(id(name), reason);
        }
        const users = [id(`parked-${reason}`)];
        expect(mine(await repo.listParkedTasks(200, { reason }))).toEqual(users);
        expect(mine(await repo.listParkedTasks()).filter((x) => x.endsWith(reason))).toEqual(users);
    });

    it('DB 를 여는 것만으로는 사용자의 작업과 리서치가 바뀌지 않는다 — 평가 명령과 마이그레이션 명령이 돌고 있는 서버 옆에서 연다', async () => {
        await add('open-task', null, { status: 'running' });
        await pool.query(`INSERT INTO research_sessions (id, topic, status) VALUES ($1, 't', 'running')`, [id('open-research')]);
        try {
            await initSchema(pool);
            const status = async (table: string, name: string) => (await pool.query<{ status: string }>(`SELECT status FROM ${table} WHERE id = $1`, [id(name)])).rows[0].status;
            expect([await status('agent_tasks', 'open-task'), await status('research_sessions', 'open-research')]).toEqual(['running', 'running']);
        } finally {
            await pool.query('DELETE FROM research_sessions WHERE id = $1', [id('open-research')]);
            await pool.query('DELETE FROM agent_tasks WHERE id = $1', [id('open-task')]);
        }
    });

    it('소유권을 끈 서버가 다시 떠도 돌고 있는 평가의 작업을 실패로 바꾸지 않는다', async () => {
        await pool.query(`INSERT INTO agent_tasks (id, goal, status, create_idempotency_key) VALUES ($1, 'g', 'running', NULL), ($2, 'g', 'running', $3)`,
            [id('boot-user'), id('boot-eval'), evalTaskKey(id('boot-eval'))]);
        // 부팅 때의 문장을 받아 둔다. 조건을 고르느라 묻는 것만 DB 에 닿는다 — 다른 시험의 작업은 바꾸지 않는다
        const sent: string[] = [];
        const boot = { query: async (sql: string) => { sent.push(sql); return /^SELECT /.test(sql) ? pool.query(sql) : { rows: [], rowCount: 0 }; } } as unknown as Pool;
        await failInterruptedWork(boot);
        const marking = sent.filter((sql) => /^UPDATE agent_tasks SET status = 'failed'/.test(sql));
        expect(marking).toHaveLength(1);
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const marked = mine((await client.query<{ id: string }>(marking[0])).rows);
            expect(marked).toContain(id('boot-user'));
            expect(marked.filter((x) => x.includes('eval'))).toEqual([]);
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });
});
