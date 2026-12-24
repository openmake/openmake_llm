/**
 * 마이그레이션 233 — 에이전트 작업의 무인 출처(agent_tasks.unattended_origin). 실제 Postgres 의 일회용 스키마에 agent_tasks 모양의
 * 표를 두고 233 파일(과 롤백 파일)을 그대로 돌린다 — 트랜잭션 안이라 끝나면 ROLLBACK 으로 아무것도 남지 않는다.
 *  ① 기존 행은 NULL(백필 없음), CHECK 는 schedule·trigger·NULL 만 받는다
 *  ② 실제 저장소(createAgentTask)가 출처를 쓰고 getAgentTask 로 다시 읽힌다 — 출처 없는 생성은 NULL
 *  ③ 다시 돌려도 안전, 롤백으로 칸이 걷힌다(다시 돌려도 안전)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { AgentTaskRepository } from '../../data/repositories/agent-task-repository';
import { clientAsPool } from '../helpers/client-as-pool';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/233_agent_task_unattended_origin.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/233_agent_task_unattended_origin.sql'), 'utf8');
const SCHEMA = `t_m233_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeIfDatabase('migration 233 — 에이전트 작업 무인 출처', () => {
    let pool: Pool;
    let client: PoolClient;

    /** 제약 위반이면 그 코드, 아니면 null — 세이브포인트로 트랜잭션을 살린다 */
    const violation = async (sql: string, params: unknown[]): Promise<string | null> => {
        await client.query('SAVEPOINT s');
        try {
            await client.query(sql, params);
            await client.query('RELEASE SAVEPOINT s');
            return null;
        } catch (e) {
            await client.query('ROLLBACK TO SAVEPOINT s');
            return (e as { code?: string }).code ?? 'error';
        }
    };
    const hasColumn = async () => (await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'agent_tasks' AND column_name = 'unattended_origin'`,
        [SCHEMA])).rows.length === 1;
    /** 같은 트랜잭션(일회용 스키마)에서 도는 실제 저장소 */
    const repo = () => new AgentTaskRepository(clientAsPool(() => client));

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`SET LOCAL search_path TO ${SCHEMA}`);
        // 저장소의 생성(주인 계정 잠금 + INSERT)이 쓰는 열만 — 233 이전 배포의 행 하나
        await client.query(`CREATE TABLE users (id TEXT PRIMARY KEY, is_active BOOLEAN)`);
        await client.query(`INSERT INTO users VALUES ('u1', TRUE)`);
        await client.query(`CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, user_id TEXT, goal TEXT NOT NULL, max_turns INT, model TEXT)`);
        await client.query(`INSERT INTO agent_tasks (id, goal) VALUES ('old', 'g')`);
    });

    afterAll(async () => {
        if (client) {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        await pool?.end();
    });

    it('① 기존 행은 NULL, CHECK 는 schedule·trigger·NULL 만', async () => {
        await client.query(migration);
        expect((await client.query(`SELECT unattended_origin FROM agent_tasks WHERE id = 'old'`)).rows).toEqual([{ unattended_origin: null }]);
        const put = (id: string, origin: string | null) =>
            violation(`INSERT INTO agent_tasks (id, goal, unattended_origin) VALUES ($1, 'g', $2)`, [id, origin]);
        expect(await put('s', 'schedule')).toBeNull();
        expect(await put('t', 'trigger')).toBeNull();
        expect(await put('n', null)).toBeNull();
        for (const bad of ['', 'cron', 'SCHEDULE']) expect(await put(`bad-${bad}`, bad)).toBe('23514');
    });

    it('② 실제 저장소가 출처를 쓰고 다시 읽힌다 — 출처 없는 생성은 NULL', async () => {
        expect(await repo().createAgentTask({ id: 'from-trigger', userId: 'u1', goal: 'g', unattendedOrigin: 'trigger' })).toBe(true);
        expect(await repo().createAgentTask({ id: 'from-schedule', userId: 'u1', goal: 'g', maxTurns: 3, unattendedOrigin: 'schedule' })).toBe(true);
        expect(await repo().createAgentTask({ id: 'by-human', userId: 'u1', goal: 'g' })).toBe(true);
        expect((await repo().getAgentTask('from-trigger'))?.unattended_origin).toBe('trigger');
        expect((await repo().getAgentTask('from-schedule'))?.unattended_origin).toBe('schedule');
        expect((await repo().getAgentTask('by-human'))?.unattended_origin).toBeNull();
    });

    it('③ 다시 돌려도 안전하고, 롤백은 칸을 걷는다(다시 돌려도 안전)', async () => {
        await client.query(migration);
        expect((await repo().getAgentTask('from-trigger'))?.unattended_origin).toBe('trigger');
        await client.query(rollback);
        expect(await hasColumn()).toBe(false);
        await client.query(rollback);
        expect((await client.query(`SELECT count(*)::int AS n FROM agent_tasks`)).rows[0].n).toBeGreaterThan(0);
    });
});
