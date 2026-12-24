/**
 * 마이그레이션 240 — user_oauth_identities. 실제 Postgres 의 일회용 스키마에서 240 파일과 롤백 파일을 그대로 돌린다
 * (트랜잭션 안이라 끝나면 ROLLBACK 으로 아무것도 남지 않는다).
 *  ① 다시 돌려도 안전하고 적힌 행을 지우지 않는다 — 기존 사용자를 백필하지도 않는다
 *  ② 한 신원은 한 계정에만, 한 계정에 같은 제공자의 신원은 하나
 *  ③ 계정을 지우면 함께 지워진다
 *  ④ 롤백은 표만 걷는다(다시 돌려도 안전)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/240_user_oauth_identities.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/240_user_oauth_identities.sql'), 'utf8');
const SCHEMA = `t_m240_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeIfDatabase('migration 240 — OAuth 신원', () => {
    let pool: Pool;
    let client: PoolClient;
    const rows = async () => (await client.query('SELECT provider, subject, user_id FROM user_oauth_identities ORDER BY provider, subject')).rows
        .map((r) => `${r.provider}/${r.subject}=${r.user_id}`);
    const insert = (provider: string, subject: string, userId: string) => client.query(
        'INSERT INTO user_oauth_identities (provider, subject, user_id) VALUES ($1, $2, $3)', [provider, subject, userId]);
    /** 유니크 위반은 트랜잭션을 깨므로 SAVEPOINT 안에서 본다 */
    const violates = async (provider: string, subject: string, userId: string) => {
        await client.query('SAVEPOINT s');
        await expect(insert(provider, subject, userId)).rejects.toMatchObject({ code: '23505' });
        await client.query('ROLLBACK TO SAVEPOINT s');
    };

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`SET LOCAL search_path TO ${SCHEMA}`);
        await client.query('CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT)');
        await client.query(`INSERT INTO users (id, email) VALUES ('u1', 'one@example.com'), ('u2', 'two@example.com')`);
    });
    afterAll(async () => {
        await client.query('ROLLBACK');
        client.release();
        await pool.end();
    });

    it('① 멱등·백필 없음 ② 유니크 둘 ③ 계정 삭제 ④ 롤백', async () => {
        await client.query(migration);
        expect(await rows()).toEqual([]);

        await insert('google', '100', 'u1');
        await insert('github', '100', 'u1');
        await insert('google', '200', 'u2');
        await client.query(migration);
        expect(await rows()).toEqual(['github/100=u1', 'google/100=u1', 'google/200=u2']);

        await violates('google', '100', 'u2');
        await violates('google', '300', 'u1');

        await client.query(`DELETE FROM users WHERE id = 'u1'`);
        expect(await rows()).toEqual(['google/200=u2']);

        await client.query(rollback);
        await client.query(rollback);
        const { rows: [left] } = await client.query('SELECT to_regclass($1) AS identities, to_regclass($2) AS users',
            [`${SCHEMA}.user_oauth_identities`, `${SCHEMA}.users`]);
        expect(left.identities).toBeNull();
        expect(left.users).not.toBeNull();
    });
});
