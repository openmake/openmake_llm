/**
 * 마이그레이션 259 되돌리기 — 실제 Postgres 의 일회용 스키마에 승인 두 표의 모양만 두고 파일을 그대로 돌린다(끝나면 ROLLBACK).
 *  ① 서버가 적힌 미소비 결정과 대기 중인 요청은 칸을 지우기 전에 닫는다(승인·대기 → aborted, 거절 → 소비 표시) — 행과 이력은 남는다
 *  ② 서버가 없는 결정·대기 중인 행과 이미 소비된 행은 그대로다
 *  ③ 두 번 돌려도 같고, 다시 적용할 수 있다
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeIfDatabase = databaseUrl ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/259_agent_task_approval_server.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/259_agent_task_approval_server.sql'), 'utf8');
const SCHEMA = `t_m259_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeIfDatabase('migration 259 되돌리기 — agent_task_approvals 의 대상 서버', () => {
    let pool: Pool;
    let client: PoolClient;

    const state = async () => Object.fromEntries((await client.query(
        'SELECT approval_id, status, consumed_at IS NOT NULL AS consumed FROM agent_task_approvals')).rows.map((r) => [r.approval_id, `${r.status}${r.consumed ? '+소비' : ''}`]));
    const events = async () => (await client.query('SELECT approval_id, kind, detail FROM agent_task_approval_events ORDER BY approval_id')).rows;
    const columns = async () => (await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'agent_task_approvals' AND column_name LIKE 'server_%' ORDER BY 1`, [SCHEMA])).rows.map((r) => r.column_name);

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(`CREATE SCHEMA ${SCHEMA}`);
        await client.query(`SET LOCAL search_path TO ${SCHEMA}`);
        await client.query('CREATE TABLE agent_task_approvals (approval_id TEXT PRIMARY KEY, status TEXT NOT NULL, consumed_at TIMESTAMPTZ, decided_at TIMESTAMPTZ)');
        await client.query(`CREATE TABLE agent_task_approval_events (id BIGSERIAL PRIMARY KEY,
            approval_id TEXT NOT NULL REFERENCES agent_task_approvals(approval_id), kind TEXT NOT NULL, detail JSONB)`);
        await client.query(migration);
        await client.query(`INSERT INTO agent_task_approvals (approval_id, status, consumed_at, server_id) VALUES
            ('a-approved', 'approved', NULL, 'mcp-a'), ('b-rejected', 'rejected', NULL, 'mcp-a'), ('c-no-server', 'approved', NULL, NULL),
            ('d-pending', 'pending', NULL, 'mcp-a'), ('e-used', 'approved', NOW(), 'mcp-a'), ('f-pending-no-server', 'pending', NULL, NULL)`);
        // 서버를 정하지 못해 이름만 적힌 승인
        await client.query(`INSERT INTO agent_task_approvals (approval_id, status, consumed_at, server_name) VALUES
            ('g-name', 'approved', NULL, 'files'), ('h-name-pending', 'pending', NULL, 'files'), ('i-name-rejected', 'rejected', NULL, 'files')`);
    });

    afterAll(async () => {
        if (client) {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        await pool?.end();
    });

    it('서버가 적힌 미소비 결정과 대기 중인 요청만 닫고 칸을 지운다 — 두 번 돌려도 같다', async () => {
        for (let i = 0; i < 2; i++) {
            await client.query(rollback);
            expect(await state()).toEqual({
                'a-approved': 'aborted', 'b-rejected': 'rejected+소비', 'c-no-server': 'approved', 'd-pending': 'aborted', 'e-used': 'approved+소비', 'f-pending-no-server': 'pending',
                'g-name': 'aborted', 'h-name-pending': 'aborted', 'i-name-rejected': 'rejected+소비',
            });
            const closed = (serverId: string | null) => (approval_id: string) => ({ approval_id, kind: 'aborted', detail: { reason: 'server_column_rollback', serverId } });
            expect(await events()).toEqual([
                ...['a-approved', 'b-rejected', 'd-pending'].map(closed('mcp-a')), ...['g-name', 'h-name-pending', 'i-name-rejected'].map(closed(null)),
            ]);
            expect(await columns()).toEqual([]);
        }
    });

    it('다시 적용할 수 있다', async () => {
        await client.query(migration);
        expect(await columns()).toEqual(['server_id', 'server_name']);
    });
});
