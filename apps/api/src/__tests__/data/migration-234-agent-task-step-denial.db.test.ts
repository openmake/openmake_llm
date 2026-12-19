/**
 * 마이그레이션 234 — 작업 스텝의 거절 표지(agent_task_steps.denial JSONB). 실제 Postgres 의 일회용 스키마에 agent_task_steps 모양의
 * 표를 두고 234 파일(과 롤백 파일)을 그대로 돌린다 — 트랜잭션 안이라 끝나면 ROLLBACK 으로 아무것도 남지 않는다.
 *  ① 기존 스텝은 NULL(되짚어 채우지 않는다), status 기본값은 그대로
 *  ② 실제 저장소(addAgentTaskStep)가 표지를 쓰고 getAgentTaskSteps 로 다시 읽힌다 — 표지 없는 스텝은 NULL
 *  ③ 다시 돌려도 안전, 롤백으로 칸이 걷힌다(다시 돌려도 안전)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { AgentTaskRepository } from '../../data/repositories/agent-task-repository';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/234_agent_task_step_denial.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/234_agent_task_step_denial.sql'), 'utf8');
const SCHEMA = `t_m234_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeIfDatabase('migration 234 — 작업 스텝 거절 표지', () => {
    let pool: Pool;
    let client: PoolClient;

    const hasColumn = async () => (await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'agent_task_steps' AND column_name = 'denial'`,
        [SCHEMA])).rows.length === 1;
    /** 같은 트랜잭션(일회용 스키마)에서 도는 실제 저장소 */
    const repo = () => new AgentTaskRepository({ query: (sql: string, params?: unknown[]) => client.query(sql, params) } as unknown as Pool);
    const step = (stepNumber: number) => ({ taskId: 't1', stepNumber, stepType: 'tool_result', toolName: 'web_search', content: 'Error: x', toolCallId: `c${stepNumber}` });

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`SET LOCAL search_path TO ${SCHEMA}`);
        // 저장소의 스텝 INSERT 가 쓰는 열만 — 234 이전 배포의 스텝 하나
        await client.query(`CREATE TABLE agent_task_steps (
            id SERIAL PRIMARY KEY, task_id TEXT NOT NULL, step_number INT NOT NULL, step_type TEXT NOT NULL, tool_name TEXT, content TEXT,
            messages_snapshot JSONB, status TEXT DEFAULT 'completed', plan_step_index INT, tool_args JSONB, tool_call_id TEXT)`);
        await client.query(`INSERT INTO agent_task_steps (task_id, step_number, step_type, content) VALUES ('old', 1, 'tool_result', 'Error: 거절')`);
    });

    afterAll(async () => {
        if (client) {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        await pool?.end();
    });

    it('① 기존 스텝은 NULL, status 기본값은 그대로', async () => {
        await client.query(migration);
        expect(await hasColumn()).toBe(true);
        expect((await client.query(`SELECT denial, status FROM agent_task_steps WHERE task_id = 'old'`)).rows).toEqual([{ denial: null, status: 'completed' }]);
    });

    it('② 실제 저장소가 표지를 쓰고 다시 읽힌다 — 표지 없는 스텝은 NULL', async () => {
        await repo().addAgentTaskStep({ ...step(1), denial: { deniedReason: 'user' } });
        await repo().addAgentTaskStep({ ...step(2), denial: { deniedPolicy: 'ssrf' } });
        await repo().addAgentTaskStep(step(3));
        const rows = await repo().getAgentTaskSteps('t1');
        expect(rows.map((r) => [r.tool_call_id, r.denial, r.status])).toEqual([
            ['c1', { deniedReason: 'user' }, 'completed'],
            ['c2', { deniedPolicy: 'ssrf' }, 'completed'],
            ['c3', null, 'completed'],
        ]);
    });

    it('③ 다시 돌려도 안전하고, 롤백은 칸을 걷는다(다시 돌려도 안전)', async () => {
        await client.query(migration);
        expect((await repo().getAgentTaskSteps('t1'))[0].denial).toEqual({ deniedReason: 'user' });
        await client.query(rollback);
        expect(await hasColumn()).toBe(false);
        await client.query(rollback);
        expect((await client.query(`SELECT count(*)::int AS n FROM agent_task_steps`)).rows[0].n).toBe(4);
    });
});
