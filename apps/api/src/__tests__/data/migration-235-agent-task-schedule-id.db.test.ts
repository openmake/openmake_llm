/**
 * 마이그레이션 235 — 에이전트 작업의 예약 id(agent_tasks.schedule_id). 실제 Postgres 의 일회용 스키마에 agent_tasks·예약·발화 이력 모양의
 * 표를 두고 235 파일(과 롤백 파일)을 그대로 돌린다 — 트랜잭션 안이라 끝나면 ROLLBACK 으로 아무것도 남지 않는다.
 *  ① 백필: 무인 출처가 예약인 행만 — 발화 이력의 'fired' 행과 예약의 마지막 작업으로 채우고, 건너뜀·오류 이력·사람이 만든 작업·트리거는 비워 둔다.
 *     updated_at 은 그대로다(겹침 판단·복구 창이 본다)
 *  ② 다시 돌려도 안전 — 이미 채운 칸을 덮지 않는다
 *  ③ 실제 저장소(createAgentTask)가 예약 id 를 쓰고 getAgentTask 로 다시 읽힌다 — 주지 않으면 NULL
 *  ④ 최신 회차 판정(isSupersededRun) — 발화 기록 전·자기 기록·뒤 발화·후속 세그먼트(체인 루트 기준)·없는 행
 *  ⑤ 롤백은 칸을 걷는다(다시 돌려도 안전)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { AgentTaskRepository } from '../../data/repositories/agent-task-repository';
import { clientAsPool } from '../helpers/client-as-pool';
import { AgentTaskScheduleRepository } from '../../data/repositories/agent-task-schedule-repository';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/235_agent_task_schedule_id.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/235_agent_task_schedule_id.sql'), 'utf8');
const SCHEMA = `t_m235_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const OLD = '2026-01-01T00:00:00.000Z';

describeIfDatabase('migration 235 — 에이전트 작업의 예약 id', () => {
    let pool: Pool;
    let client: PoolClient;

    const scheduleIdOf = async (id: string) => (await client.query(`SELECT schedule_id FROM agent_tasks WHERE id = $1`, [id])).rows[0]?.schedule_id ?? null;
    const hasColumn = async () => (await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'agent_tasks' AND column_name = 'schedule_id'`,
        [SCHEMA])).rows.length === 1;
    /** 같은 트랜잭션(일회용 스키마)에서 도는 실제 저장소 */
    const db = clientAsPool(() => client);
    const taskRepo = () => new AgentTaskRepository(db);
    const scheduleRepo = () => new AgentTaskScheduleRepository(db);

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`SET LOCAL search_path TO ${SCHEMA}`);
        // 235 이전 배포의 모양 — 저장소의 생성(주인 계정 잠금 + INSERT)·판정 질의가 쓰는 열만
        await client.query(`CREATE TABLE users (id TEXT PRIMARY KEY, is_active BOOLEAN)`);
        await client.query(`INSERT INTO users VALUES ('u1', TRUE)`);
        await client.query(`CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, user_id TEXT, goal TEXT NOT NULL, max_turns INT, model TEXT,
            unattended_origin TEXT, chain_root_task_id TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())`);
        await client.query(`CREATE TABLE agent_task_schedules (id TEXT PRIMARY KEY, user_id TEXT, goal TEXT NOT NULL, next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_run_at TIMESTAMPTZ, last_task_id TEXT)`);
        await client.query(`CREATE TABLE agent_task_schedule_runs (id SERIAL PRIMARY KEY, schedule_id TEXT NOT NULL, user_id TEXT, task_id TEXT,
            outcome TEXT NOT NULL, error TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);
        const task = (id: string, origin: string | null) =>
            client.query(`INSERT INTO agent_tasks (id, goal, unattended_origin, updated_at) VALUES ($1, 'g', $2, $3)`, [id, origin, OLD]);
        await task('by-run', 'schedule');       // 발화 이력 'fired' 로 잇는다
        await task('by-last', 'schedule');      // 이력이 빠졌어도(기록 실패) 예약의 마지막 작업으로 잇는다
        await task('skipped-only', 'schedule'); // 건너뜀·오류 이력만 — 그 발화가 만든 작업이 아니다
        await task('before-233', null);         // 233 전의 예약 작업(출처 없음) — 채우지 않는다
        await task('trigger', 'trigger');
        await client.query(`INSERT INTO agent_task_schedule_runs (schedule_id, task_id, outcome) VALUES
            ('sch-a', 'by-run', 'fired'), ('sch-x', 'skipped-only', 'skipped'), ('sch-x', 'skipped-only', 'error'),
            ('sch-old', 'before-233', 'fired'), ('sch-t', 'trigger', 'fired')`);
        await client.query(`INSERT INTO agent_task_schedules (id, goal, last_task_id) VALUES ('sch-b', 'g', 'by-last'), ('sch-old2', 'g', 'before-233')`);
    });

    afterAll(async () => {
        if (client) {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        await pool?.end();
    });

    it('① 백필 — 예약 출처 행만 발화 이력·마지막 작업으로 채우고, updated_at 은 그대로', async () => {
        await client.query(migration);
        expect(await hasColumn()).toBe(true);
        expect(await scheduleIdOf('by-run')).toBe('sch-a');
        expect(await scheduleIdOf('by-last')).toBe('sch-b');
        expect(await scheduleIdOf('skipped-only')).toBeNull();
        expect(await scheduleIdOf('before-233')).toBeNull();
        expect(await scheduleIdOf('trigger')).toBeNull();
        const updated = (await client.query(`SELECT count(*)::int AS n FROM agent_tasks WHERE updated_at <> $1`, [OLD])).rows[0].n;
        expect(updated).toBe(0);
    });

    it('② 다시 돌려도 안전 — 이미 채운 칸을 덮지 않는다', async () => {
        await client.query(`UPDATE agent_tasks SET schedule_id = 'kept' WHERE id = 'by-run'`);
        await client.query(migration);
        expect(await scheduleIdOf('by-run')).toBe('kept');
        expect(await scheduleIdOf('by-last')).toBe('sch-b');
        expect(await scheduleIdOf('trigger')).toBeNull();
    });

    it('③ 실제 저장소가 예약 id 를 쓰고 다시 읽힌다 — 주지 않으면 NULL', async () => {
        expect(await taskRepo().createAgentTask({ id: 'from-schedule', userId: 'u1', goal: 'g', unattendedOrigin: 'schedule', scheduleId: 'sch-new' })).toBe(true);
        expect(await taskRepo().createAgentTask({ id: 'by-human', userId: 'u1', goal: 'g' })).toBe(true);
        expect((await taskRepo().getAgentTask('from-schedule'))?.schedule_id).toBe('sch-new');
        expect((await taskRepo().getAgentTask('by-human'))?.schedule_id).toBeNull();
    });

    describe('④ 최신 회차 판정(isSupersededRun)', () => {
        const at = (hhmm: string) => `2026-12-21T${hhmm}:00.000Z`;
        beforeAll(async () => {
            await client.query(`INSERT INTO agent_tasks (id, goal, created_at) VALUES ('run', 'g', $1), ('root', 'g', $1), ('newer', 'g', $2)`, [at('10:00'), at('11:00')]);
            await client.query(`INSERT INTO agent_tasks (id, goal, chain_root_task_id, created_at) VALUES ('seg', 'g', 'root', $1)`, [at('12:00')]);
            await client.query(`INSERT INTO agent_task_schedules (id, goal, last_task_id, last_run_at) VALUES
                ('own', 'g', 'run', $1),       -- 자기 발화 기록 뒤
                ('pre', 'g', 'prev', $2),      -- 발화 기록(markRun) 전 — 앞 회차가 남은 상태
                ('later', 'g', 'newer', $3),   -- 그 뒤 다른 발화가 작업을 만들고 기록했다
                ('chain', 'g', 'root', $1),    -- 후속 세그먼트의 루트가 마지막 작업
                ('mid', 'g', 'newer', $3),     -- 루트(10:00)와 후속 생성(12:00) 사이의 발화
                ('never', 'g', NULL, NULL)`, [at('10:01'), at('09:00'), at('11:01')]);
        });

        it.each([
            ['자기 발화 기록 뒤면 최신', 'own', 'run', false],
            ['발화 기록 전(마지막 발화가 이 작업보다 앞)도 최신 — 기록보다 먼저 끝난 처음 실행', 'pre', 'run', false],
            ['그 뒤 다른 발화가 있었으면 앞 회차', 'later', 'run', true],
            ['후속 세그먼트는 체인 루트로 본다 — 루트가 마지막 작업이면 최신', 'chain', 'seg', false],
            ['후속 세그먼트 — 루트 뒤의 발화가 있으면 후속이 그보다 늦게 생겼어도 앞 회차', 'mid', 'seg', true],
            ['발화 기록이 없는 예약은 최신', 'never', 'run', false],
            ['없는 예약은 false', 'gone', 'run', false],
            ['없는 작업은 false', 'later', 'missing', false],
        ])('%s', async (_label, scheduleId, taskId, expected) => {
            await expect(scheduleRepo().isSupersededRun(scheduleId, taskId)).resolves.toBe(expected);
        });
    });

    it('⑤ 롤백은 칸을 걷고, 다시 돌려도 안전하다', async () => {
        await client.query(rollback);
        expect(await hasColumn()).toBe(false);
        await client.query(rollback);
        expect((await client.query(`SELECT count(*)::int AS n FROM agent_tasks`)).rows[0].n).toBeGreaterThan(0);
    });
});
