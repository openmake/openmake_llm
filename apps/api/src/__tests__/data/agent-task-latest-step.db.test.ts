/**
 * 저장된 스텝에서 다음 번호를 정하는 조회(getLatestAgentTaskStep) — 실제 Postgres 의 일회용 스키마에서 돈다.
 * 트랜잭션 안이라 끝나면 ROLLBACK 으로 아무것도 남지 않는다.
 */
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { AgentTaskRepository } from '../../data/repositories/agent-task-repository';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const SCHEMA = `t_latest_step_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeIfDatabase('getLatestAgentTaskStep', () => {
    let pool: Pool;
    let client: PoolClient;
    const repo = () => new AgentTaskRepository({ query: (sql: string, params?: unknown[]) => client.query(sql, params) } as unknown as Pool);

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`SET LOCAL search_path TO ${SCHEMA}`);
        await client.query('CREATE TABLE agent_task_steps (task_id TEXT NOT NULL, step_number INT NOT NULL, step_type TEXT NOT NULL, content TEXT, UNIQUE (task_id, step_number))');
        // 번호가 비어 있고(3) 저장 차례가 번호 차례와 다른 작업 — 개수나 마지막에 저장한 행으로는 다음 번호를 알 수 없다
        await client.query(`INSERT INTO agent_task_steps VALUES ('t1', 0, 'plan', 'a'), ('t1', 4, 'tool_result', 'd'), ('t1', 1, 'diff', 'b'), ('t1', 2, 'diff', 'c'), ('t2', 9, 'diff', 'z')`);
    });

    afterAll(async () => {
        if (client) {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        await pool?.end();
    });

    it('그 작업에서 번호가 가장 큰 스텝을 준다 — 종류를 주면 그 종류에서', async () => {
        expect(await repo().getLatestAgentTaskStep('t1')).toEqual({ step_number: 4, content: 'd' });
        expect(await repo().getLatestAgentTaskStep('t1', 'diff')).toEqual({ step_number: 2, content: 'c' });
    });

    it('스텝이 없으면 null', async () => {
        expect(await repo().getLatestAgentTaskStep('none')).toBeNull();
        expect(await repo().getLatestAgentTaskStep('t1', 'judge')).toBeNull();
    });
});
