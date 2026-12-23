/**
 * 마이그레이션 237 — users.email_verified_at. 실제 Postgres 의 일회용 스키마에서 237 파일과 롤백 파일을 그대로 돌린다
 * (트랜잭션 안이라 끝나면 ROLLBACK 으로 아무것도 남지 않는다).
 *  ① 백필하지 않는다 — 관리자도 NULL(선점 가입 뒤 승격된 관리자를 확인됨으로 적지 않는다, 보안 점검 G-2)
 *  ② 다시 돌려도 안전 — 이미 채운 시각은 그대로
 *  ③ 롤백은 열을 걷는다(다시 돌려도 안전)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/237_users_email_verified_at.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/237_users_email_verified_at.sql'), 'utf8');
const SCHEMA = `t_m237_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeIfDatabase('migration 237 — 이메일 소유 확인 시각', () => {
    let pool: Pool;
    let client: PoolClient;
    const verified = async () => Object.fromEntries((await client.query('SELECT id, email_verified_at FROM users ORDER BY id')).rows
        .map((r) => [r.id, r.email_verified_at === null ? null : r.email_verified_at.toISOString()]));

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`SET LOCAL search_path TO ${SCHEMA}`);
        await client.query(`CREATE TABLE users (id TEXT PRIMARY KEY, role TEXT DEFAULT 'user')`);
        await client.query(`INSERT INTO users (id, role) VALUES ('admin1', 'admin'), ('guest1', 'guest'), ('user1', 'user')`);
    });
    afterAll(async () => {
        await client.query('ROLLBACK');
        client.release();
        await pool.end();
    });

    it('① 관리자도 백필하지 않는다 ② 다시 돌려도 바뀌지 않는다 ③ 롤백은 열을 걷는다', async () => {
        await client.query(migration);
        expect(await verified()).toEqual({ admin1: null, guest1: null, user1: null });

        await client.query(`UPDATE users SET email_verified_at = NOW() WHERE id = 'user1'`);
        const marked = await verified();
        await client.query(migration);
        expect(await verified()).toEqual(marked);
        expect(marked).toEqual({ admin1: null, guest1: null, user1: expect.any(String) });

        await client.query(rollback);
        await client.query(rollback);
        const column = await client.query(
            `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'users' AND column_name = 'email_verified_at'`, [SCHEMA]);
        expect(column.rows).toHaveLength(0);
    });
});
