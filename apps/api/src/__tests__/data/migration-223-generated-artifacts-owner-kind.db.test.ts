/**
 * 마이그레이션 223 — generated_artifacts.owner_kind(게스트 표시). 실제 Postgres 의 일회용 스키마에 168 모양의 표를 두고
 * 223 파일(과 롤백 파일)을 그대로 돌린다 — 트랜잭션 안이라 끝나면 ROLLBACK 으로 아무것도 남지 않는다.
 *  ① 백필: 소유자 NULL·미삭제 → guest(종전 공개 유지), 소유자 있음 → user, 소유자 NULL·삭제 표시 → user(fail-closed)
 *  ② 다시 돌려도 백필은 돌지 않는다 — 그 사이 소유자가 지워져 NULL 이 된 user 행이 guest(공개)로 바뀌지 않는다
 *  ③ 열 기본값 user(이 열을 채우지 않는 INSERT 는 비공개) · guest 행은 소유자를 가질 수 없다(CHECK)
 *  ④ 롤백: 소유자가 지워진 user 행을 삭제 표시한 뒤 열·제약을 걷는다(다시 돌려도 안전)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/223_generated_artifacts_owner_kind.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/223_generated_artifacts_owner_kind.sql'), 'utf8');
const SCHEMA = `t_m223_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeIfDatabase('migration 223 — generated_artifacts.owner_kind', () => {
    let pool: Pool;
    let client: PoolClient;

    const kinds = async () => Object.fromEntries(
        (await client.query('SELECT file_name, owner_kind FROM generated_artifacts ORDER BY file_name')).rows.map((r) => [r.file_name, r.owner_kind]));

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`SET LOCAL search_path TO ${SCHEMA}`);
        // 168 의 표에서 판정·백필에 쓰는 열만
        await client.query('CREATE TABLE users (id TEXT PRIMARY KEY)');
        await client.query(`CREATE TABLE generated_artifacts (
            id BIGSERIAL PRIMARY KEY, file_name VARCHAR(200) NOT NULL UNIQUE,
            owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL, deleted_at TIMESTAMPTZ)`);
        await client.query(`INSERT INTO users (id) VALUES ('u1'), ('u2')`);
        await client.query(`INSERT INTO generated_artifacts (file_name, owner_user_id, deleted_at) VALUES
            ('a-user.png', 'u1', NULL), ('b-user.png', 'u2', NULL), ('g-guest.png', NULL, NULL), ('d-deleted.png', NULL, NOW())`);
    });

    afterAll(async () => {
        if (client) {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        await pool?.end();
    });

    it('① 백필 — 소유자 NULL·미삭제만 guest, 나머지는 user', async () => {
        await client.query(migration);
        expect(await kinds()).toEqual({ 'a-user.png': 'user', 'b-user.png': 'user', 'd-deleted.png': 'user', 'g-guest.png': 'guest' });
    });

    it('② 다시 돌려도 소유자가 지워진 user 행은 guest 로 바뀌지 않는다', async () => {
        await client.query(`DELETE FROM users WHERE id = 'u2'`);
        expect((await client.query(`SELECT owner_user_id FROM generated_artifacts WHERE file_name = 'b-user.png'`)).rows[0].owner_user_id).toBeNull();
        await client.query(migration);
        expect(await kinds()).toEqual({ 'a-user.png': 'user', 'b-user.png': 'user', 'd-deleted.png': 'user', 'g-guest.png': 'guest' });
        const constraints = await client.query(
            `SELECT COUNT(*)::int AS n FROM pg_constraint WHERE conname = 'generated_artifacts_owner_kind_chk' AND connamespace = $1::regnamespace`, [SCHEMA]);
        expect(constraints.rows[0].n).toBe(1);
    });

    it('③ 기본값은 user(비공개) · guest 행은 소유자를 가질 수 없다 · 모르는 값은 거절', async () => {
        await client.query(`INSERT INTO generated_artifacts (file_name, owner_user_id) VALUES ('n-nokind.png', NULL)`);
        expect((await kinds())['n-nokind.png']).toBe('user');
        for (const sql of [
            `INSERT INTO generated_artifacts (file_name, owner_user_id, owner_kind) VALUES ('x-guest-owner.png', 'u1', 'guest')`,
            `UPDATE generated_artifacts SET owner_kind = 'guest' WHERE file_name = 'a-user.png'`,
            `INSERT INTO generated_artifacts (file_name, owner_user_id, owner_kind) VALUES ('x-public.png', NULL, 'public')`,
        ]) {
            await client.query('SAVEPOINT chk');
            await expect(client.query(sql)).rejects.toMatchObject({ code: '23514' });
            await client.query('ROLLBACK TO SAVEPOINT chk');
        }
    });

    it('④ 롤백 — 소유자가 지워진 user 행은 삭제 표시한 뒤 열을 걷는다(게스트 행은 그대로)', async () => {
        await client.query(rollback);
        await client.query(rollback); // 다시 돌려도 안전
        const rows = await client.query('SELECT file_name, deleted_at IS NOT NULL AS deleted FROM generated_artifacts ORDER BY file_name');
        expect(Object.fromEntries(rows.rows.map((r) => [r.file_name, r.deleted]))).toEqual({
            'a-user.png': false, 'b-user.png': true, 'd-deleted.png': true, 'g-guest.png': false, 'n-nokind.png': true,
        });
        const column = await client.query(
            `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'generated_artifacts' AND column_name = 'owner_kind'`, [SCHEMA]);
        expect(column.rowCount).toBe(0);
    });
});
