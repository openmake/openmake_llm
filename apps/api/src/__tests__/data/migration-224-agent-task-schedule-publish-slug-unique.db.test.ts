/**
 * 마이그레이션 224 — agent_task_schedules.publish_slug 를 스케줄 하나만 쓰게 한다(대소문자 무시 부분 UNIQUE 인덱스).
 * 실제 Postgres 의 일회용 스키마에 065·084 모양의 표를 두고 224 파일(과 롤백 파일)을 그대로 돌린다 — 트랜잭션 안이라 끝나면
 * ROLLBACK 으로 아무것도 남지 않는다.
 *  ① 이미 겹친 slug 가 있어도 실패하지 않는다 — 겹친 slug 마다 가장 먼저 만든 스케줄(created_at, 같으면 id)만 남기고 나머지는 NULL,
 *     대소문자만 다른 slug 도 겹침이다 · 비운 수는 NOTICE 로 남는다 · 겹치지 않은 행은 손대지 않는다
 *  ② 그 뒤로는 같은 slug(대소문자만 다른 것 포함)를 넣거나 바꿀 수 없다 · NULL 은 여럿이어도 된다
 *  ③ 다시 돌려도 바뀌는 것이 없다(인덱스 1개, NOTICE 없음)
 *  ④ 롤백: 인덱스를 걷는다(다시 돌려도 안전) — 걷은 뒤에는 같은 slug 를 다시 쓸 수 있다
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/224_agent_task_schedule_publish_slug_unique.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/224_agent_task_schedule_publish_slug_unique.sql'), 'utf8');
const SCHEMA = `t_m224_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const INDEX = 'uq_agent_task_schedules_publish_slug';

describeIfDatabase('migration 224 — agent_task_schedules.publish_slug 유일', () => {
    let pool: Pool;
    let client: PoolClient;
    const notices: string[] = [];
    const onNotice = (msg: { message?: string }) => { notices.push(msg.message ?? ''); };

    const slugs = async () => Object.fromEntries(
        (await client.query('SELECT id, publish_slug FROM agent_task_schedules ORDER BY id')).rows.map((r) => [r.id, r.publish_slug]));
    const schedule = (id: string, slug: string | null) => client.query(
        `INSERT INTO agent_task_schedules (id, user_id, goal, interval_seconds, next_run_at, publish_slug) VALUES ($1, 'u1', 'g', 3600, NOW(), $2)`,
        [id, slug]);
    /** 실패가 예상되는 문장 — 트랜잭션이 깨지지 않게 SAVEPOINT 로 감싼다 */
    const expectUniqueViolation = async (sql: string, params: unknown[]) => {
        await client.query('SAVEPOINT dup');
        await expect(client.query(sql, params)).rejects.toMatchObject({ code: '23505', constraint: INDEX });
        await client.query('ROLLBACK TO SAVEPOINT dup');
    };
    const indexCount = async () => (await client.query(
        'SELECT COUNT(*)::int AS n FROM pg_indexes WHERE schemaname = $1 AND indexname = $2', [SCHEMA, INDEX])).rows[0].n;

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        client.on('notice', onNotice);
        await client.query('BEGIN');
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`SET LOCAL search_path TO ${SCHEMA}`);
        // 065 + 084 의 표에서 224 가 쓰는 열만(제약·기본값은 065 그대로)
        await client.query('CREATE TABLE users (id TEXT PRIMARY KEY)');
        await client.query(`CREATE TABLE agent_task_schedules (
            id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, goal TEXT NOT NULL,
            cron TEXT, interval_seconds INTEGER, next_run_at TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), publish_slug TEXT,
            CONSTRAINT agent_task_schedules_timing_check CHECK (cron IS NOT NULL OR interval_seconds IS NOT NULL))`);
        await client.query(`INSERT INTO users (id) VALUES ('u1'), ('u2')`);
        // 겹침 넷: daily(다른 사용자·대소문자 포함 3개) · weekly(같은 시각 — id 순) · night(created_at NULL 은 뒤로) — 그리고 겹치지 않는 행
        await client.query(`INSERT INTO agent_task_schedules (id, user_id, goal, interval_seconds, next_run_at, created_at, updated_at, publish_slug) VALUES
            ('s01', 'u1', 'g', 3600, NOW(), '2026-01-01', '2026-01-01', 'daily'),
            ('s02', 'u2', 'g', 3600, NOW(), '2026-02-01', '2026-02-01', 'daily'),
            ('s03', 'u1', 'g', 3600, NOW(), '2026-03-01', '2026-03-01', 'Daily'),
            ('s04', 'u2', 'g', 3600, NOW(), '2026-01-05', '2026-01-05', 'weekly'),
            ('s05', 'u1', 'g', 3600, NOW(), '2026-01-05', '2026-01-05', 'weekly'),
            ('s06', 'u1', 'g', 3600, NOW(), NULL,         '2026-01-01', 'night'),
            ('s07', 'u2', 'g', 3600, NOW(), '2026-04-01', '2026-04-01', 'night'),
            ('s08', 'u1', 'g', 3600, NOW(), '2026-01-01', '2026-01-01', 'solo'),
            ('s09', 'u1', 'g', 3600, NOW(), '2026-01-01', '2026-01-01', NULL),
            ('s10', 'u2', 'g', 3600, NOW(), '2026-01-01', '2026-01-01', NULL)`);
    });

    afterAll(async () => {
        if (client) {
            client.removeListener('notice', onNotice);
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        await pool?.end();
    });

    it('① 겹친 slug 는 먼저 만든 스케줄만 지키고 나머지는 NULL — 실패하지 않는다', async () => {
        notices.length = 0;
        await client.query(migration);
        expect(await slugs()).toEqual({
            s01: 'daily', s02: null, s03: null,
            s04: 'weekly', s05: null,
            s06: null, s07: 'night',
            s08: 'solo', s09: null, s10: null,
        });
        expect(notices.filter((n) => n.startsWith('[224]'))).toEqual([expect.stringContaining(': 4 개 스케줄')]);
        // 비운 행만 updated_at 이 바뀐다
        const touched = await client.query(`SELECT id FROM agent_task_schedules WHERE updated_at > '2026-06-01' ORDER BY id`);
        expect(touched.rows.map((r) => r.id)).toEqual(['s02', 's03', 's05', 's06']);
        expect(await indexCount()).toBe(1);
    });

    it('② 같은 slug(대소문자만 다른 것 포함)는 더 넣거나 바꿀 수 없다 · NULL 은 여럿이어도 된다', async () => {
        const insert = `INSERT INTO agent_task_schedules (id, user_id, goal, interval_seconds, next_run_at, publish_slug) VALUES ($1, 'u2', 'g', 3600, NOW(), $2)`;
        await expectUniqueViolation(insert, ['n1', 'daily']);
        await expectUniqueViolation(insert, ['n2', 'DAILY']);
        await expectUniqueViolation('UPDATE agent_task_schedules SET publish_slug = $1 WHERE id = $2', ['Solo', 's09']);
        await schedule('n3', null);
        await schedule('n4', null);
        await schedule('n5', 'fresh');
        expect((await slugs()).n5).toBe('fresh');
    });

    it('③ 다시 돌려도 바뀌는 것이 없다', async () => {
        const before = await slugs();
        notices.length = 0;
        await client.query(migration);
        expect(await slugs()).toEqual(before);
        expect(notices.filter((n) => n.startsWith('[224]'))).toEqual([]);
        expect(await indexCount()).toBe(1);
    });

    it('④ 롤백 — 인덱스를 걷는다(다시 돌려도 안전), 그 뒤엔 같은 slug 를 다시 쓸 수 있다', async () => {
        await client.query(rollback);
        await client.query(rollback);
        expect(await indexCount()).toBe(0);
        await schedule('r1', 'daily');
        const daily = await client.query(`SELECT id FROM agent_task_schedules WHERE publish_slug = 'daily' ORDER BY id`);
        expect(daily.rows.map((r) => r.id)).toEqual(['r1', 's01']);
    });
});
