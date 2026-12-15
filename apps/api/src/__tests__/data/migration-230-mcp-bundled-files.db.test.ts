/**
 * 마이그레이션 230 — 동봉 MCP 서버 파일(extension_install_blobs · mcp_server_files). 실제 Postgres 의 일회용 스키마에 mcp_servers 모양의
 * 표를 두고 230 파일(과 롤백 파일)을 그대로 돌린다 — 트랜잭션 안이라 끝나면 ROLLBACK 으로 아무것도 남지 않는다.
 *  ① 해시·크기·경로 제약(내용 길이 = size, 64자 소문자 hex, 상대 경로만)
 *  ② 서버 행을 지우면 그 파일도 지워진다(CASCADE)
 *  ③ 다시 돌려도 안전, 롤백으로 두 표가 걷힌다(다시 돌려도 안전)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/230_mcp_bundled_files.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/230_mcp_bundled_files.sql'), 'utf8');
const SCHEMA = `t_m230_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const SHA = 'a'.repeat(64);

describeIfDatabase('migration 230 — 동봉 MCP 서버 파일', () => {
    let pool: Pool;
    let client: PoolClient;

    /** 제약 위반이면 그 이름, 아니면 null — 세이브포인트로 트랜잭션을 살린다 */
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
    const tables = async () => (await client.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name`, [SCHEMA])).rows.map((r) => r.table_name);

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`SET LOCAL search_path TO ${SCHEMA}`);
        await client.query('CREATE TABLE mcp_servers (id TEXT PRIMARY KEY)');
        await client.query(`INSERT INTO mcp_servers (id) VALUES ('mcp-1'), ('mcp-2')`);
    });

    afterAll(async () => {
        if (client) {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        await pool?.end();
    });

    it('① 제약 — 내용 길이·해시 모양·상대 경로', async () => {
        await client.query(migration);
        const put = (sha: string, size: number, content: Buffer) =>
            violation(`INSERT INTO extension_install_blobs (sha256, size, content) VALUES ($1, $2, $3)`, [sha, size, content]);
        expect(await put(SHA, 3, Buffer.from([0, 255, 1]))).toBeNull();
        expect(await put('b'.repeat(64), 4, Buffer.from([0, 255, 1]))).toBe('23514');
        expect(await put('XYZ', 1, Buffer.from([1]))).toBe('23514');
        const file = (path: string) =>
            violation(`INSERT INTO mcp_server_files (server_id, rel_path, sha256, size, content) VALUES ('mcp-1', $1, $2, 1, $3)`, [path, SHA, Buffer.from([7])]);
        expect(await file('server.mjs')).toBeNull();
        expect(await file('lib/a.js')).toBeNull();
        for (const bad of ['', '/etc/passwd', '../x', 'a/../b', './a', 'a/.']) expect(await file(bad)).toBe('23514');
        expect(await violation(`INSERT INTO mcp_server_files (server_id, rel_path, sha256, size, content) VALUES ('nope', 'x', $1, 1, $2)`, [SHA, Buffer.from([7])])).toBe('23503');
    });

    it('② 서버 행을 지우면 그 파일도 지워진다', async () => {
        await client.query(`INSERT INTO mcp_server_files (server_id, rel_path, sha256, size, content) VALUES ('mcp-2', 'server.mjs', $1, 1, $2)`, [SHA, Buffer.from([1])]);
        await client.query(`DELETE FROM mcp_servers WHERE id = 'mcp-1'`);
        expect((await client.query(`SELECT server_id, rel_path FROM mcp_server_files ORDER BY server_id`)).rows).toEqual([{ server_id: 'mcp-2', rel_path: 'server.mjs' }]);
    });

    it('③ 다시 돌려도 안전하고, 롤백은 두 표를 걷는다(다시 돌려도 안전)', async () => {
        await client.query(migration);
        expect(await tables()).toEqual(['extension_install_blobs', 'mcp_server_files', 'mcp_servers']);
        await client.query(rollback);
        await client.query(rollback);
        expect(await tables()).toEqual(['mcp_servers']);
    });
});
