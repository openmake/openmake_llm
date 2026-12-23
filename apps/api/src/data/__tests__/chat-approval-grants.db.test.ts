/**
 * 채팅 승인 계속 허용 기록(236) — 실제 Postgres(2026-12-21). TEST_DATABASE_URL 이 없으면 skip 한다(일회용 컨테이너 전용).
 * 대화·사용자 표를 일회용 스키마에 만들고 236 파일(과 롤백 파일)을 그대로 돌린 뒤 데이터 함수를 부른다.
 */
jest.mock('../models/unified-database', () => ({ getPool: jest.fn() }));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { getPool } from '../models/unified-database';
import { deleteChatApprovalGrant, hasChatApprovalGrant, insertChatApprovalGrant } from '../chat-approval-grants';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_chat_grant_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const DB_DIR = resolve(__dirname, '../../../../../db');
const migration = readFileSync(resolve(DB_DIR, 'migrations/236_chat_approval_grants.sql'), 'utf8');
const rollback = readFileSync(resolve(DB_DIR, 'migrations/rollbacks/236_chat_approval_grants.sql'), 'utf8');

describeOrSkip('chat_approval_grants(236) — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;
    const key = { sessionId: 's1', userId: 'u1', scopeKey: 'srv-1' };
    const count = async () => Number((await pool.query('SELECT count(*) AS n FROM chat_approval_grants')).rows[0].n);

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA}` }); // public 을 넣으면 두 번째 롤백이 공용 표를 지운다
        (getPool as jest.Mock).mockReturnValue(pool);
        await pool.query('CREATE TABLE users (id TEXT PRIMARY KEY)');
        await pool.query('CREATE TABLE conversation_sessions (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE)');
        await pool.query(migration);
        await pool.query(migration); // 두 번 돌려도 같다
    });
    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE users CASCADE');
        await pool.query(`INSERT INTO users (id) VALUES ('u1'), ('u2')`);
        await pool.query(`INSERT INTO conversation_sessions (id, user_id) VALUES ('s1', 'u1'), ('s2', 'u1')`);
    });

    it('남긴 (대화, 사용자, 서버)만 있고, 하나라도 다르면 없다', async () => {
        expect(await hasChatApprovalGrant(key)).toBe(false);
        expect(await insertChatApprovalGrant({ ...key, scopeLabel: 'crm' })).toBe(true);
        expect(await hasChatApprovalGrant(key)).toBe(true);
        for (const other of [{ sessionId: 's2' }, { userId: 'u2' }, { scopeKey: 'srv-2' }]) {
            expect(await hasChatApprovalGrant({ ...key, ...other })).toBe(false);
        }
    });

    it('같은 것을 다시 남기면 false 이고 처음 기록이 그대로다', async () => {
        await insertChatApprovalGrant({ ...key, scopeLabel: 'crm' });
        expect(await insertChatApprovalGrant({ ...key, scopeLabel: 'renamed' })).toBe(false);
        expect(await count()).toBe(1);
        expect(await deleteChatApprovalGrant(key)).toBe('crm');
    });

    it('거두면 표시 이름을 돌려주고, 남의 것이나 없는 것은 null 이며 지우지 않는다', async () => {
        await insertChatApprovalGrant({ ...key, scopeLabel: 'crm' });
        expect(await deleteChatApprovalGrant({ ...key, userId: 'u2' })).toBeNull();
        expect(await hasChatApprovalGrant(key)).toBe(true);
        expect(await deleteChatApprovalGrant(key)).toBe('crm');
        expect(await deleteChatApprovalGrant(key)).toBeNull();
        expect(await hasChatApprovalGrant(key)).toBe(false);
    });

    it('대화나 사용자를 지우면 함께 지워지고, 없는 대화에는 남길 수 없다', async () => {
        await insertChatApprovalGrant({ ...key, scopeLabel: 'crm' });
        await insertChatApprovalGrant({ ...key, sessionId: 's2', scopeLabel: 'crm' });
        await pool.query(`DELETE FROM conversation_sessions WHERE id = 's1'`);
        expect(await count()).toBe(1);
        await pool.query(`DELETE FROM users WHERE id = 'u1'`);
        expect(await count()).toBe(0);
        await expect(insertChatApprovalGrant({ ...key, sessionId: 'gone', scopeLabel: 'crm' })).rejects.toThrow(/foreign key/);
    });

    it('롤백은 표를 지우고 다시 올릴 수 있다', async () => {
        await pool.query(rollback);
        await pool.query(rollback);
        expect((await pool.query(`SELECT to_regclass('${SCHEMA}.chat_approval_grants') AS t`)).rows[0].t).toBeNull();
        await pool.query(migration);
        expect(await count()).toBe(0);
    });
});
