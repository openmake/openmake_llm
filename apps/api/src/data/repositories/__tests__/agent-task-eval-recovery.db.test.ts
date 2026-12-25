/**
 * 서버의 복구가 평가의 작업을 이어받지 않는다 — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 * 평가는 서버와 다른 프로세스가 돌린다. 강제로 끝난 뒤 서버가 이어 돌리면 봉인 과제가 한 번 더 돌고, 재는 쪽은 그것을 모른다.
 */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { evalTaskKey } from '../../../config/evaluation-run';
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
});
