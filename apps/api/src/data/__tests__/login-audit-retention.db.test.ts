/**
 * 성공 로그인 기록의 보존 정리(실제 Postgres, TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * 이메일 소유가 확인되지 않은 계정에 OAuth 로그인이 붙으면, 전에 OAuth 로 들어온 기록이 있는지로 주인의 계정인지 가린다. 그 기록이
 * 보존 기간(90일)에 지워지면 오래 로그인하지 않은 주인의 예약·트리거가 꺼진다 — 확인되기 전까지는 남긴다.
 */
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
let mockPool: Pool;
jest.mock('../models/unified-database', () => ({
    getPool: () => mockPool,
    getUnifiedDatabase: () => ({ getPool: () => mockPool }),
}));

import { purgeLoginAudit } from '../db-retention';
import { hasPriorOAuthLogin } from '../user-delegated-access';

const TAG = randomUUID().replace(/-/g, '').slice(0, 10);
const RETENTION_DAYS = 90;
const user = { unverified: `aud-unv-${TAG}`, exchange: `aud-exc-${TAG}`, password: `aud-pw-${TAG}`, sso: `aud-sso-${TAG}`, verified: `aud-ver-${TAG}` };

async function addLogin(userId: string, details: Record<string, string>, daysAgo = RETENTION_DAYS + 10): Promise<void> {
    await mockPool.query(
        `INSERT INTO audit_logs (user_id, action, resource_type, details, timestamp) VALUES ($1, 'login.succeeded', 'user', $2, NOW() - make_interval(days => $3))`,
        [userId, JSON.stringify(details), daysAgo]);
}
const loginsOf = async (userId: string): Promise<number> =>
    (await mockPool.query(`SELECT 1 FROM audit_logs WHERE user_id = $1 AND action = 'login.succeeded'`, [userId])).rows.length;

describeOrSkip('성공 로그인 기록의 보존 정리 (실제 Postgres)', () => {
    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 2 });
        for (const id of Object.values(user)) {
            await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [id]);
        }
        await mockPool.query('UPDATE users SET email_verified_at = NOW() WHERE id = $1', [user.verified]);
        await addLogin(user.unverified, { method: 'oauth', provider: 'google' });
        await addLogin(user.exchange, { method: 'exchange', provider: 'sso:ios:github' });
        await addLogin(user.password, { method: 'password' });
        await addLogin(user.password, { method: 'password' }, 1);
        await addLogin(user.sso, { method: 'exchange', provider: 'sso:ios:session' });
        await addLogin(user.verified, { method: 'oauth', provider: 'google' });
        await purgeLoginAudit(mockPool, RETENTION_DAYS);
    });

    afterAll(async () => {
        await mockPool.query('DELETE FROM audit_logs WHERE user_id = ANY($1::text[])', [Object.values(user)]);
        await mockPool.query('DELETE FROM users WHERE id = ANY($1::text[])', [Object.values(user)]);
        await mockPool.end();
    });

    it('미확인 계정의 OAuth 로그인 기록은 보존 기간이 지나도 남아, 주인의 계정으로 가려진다', async () => {
        for (const id of [user.unverified, user.exchange]) {
            expect({ id, logins: await loginsOf(id), prior: await hasPriorOAuthLogin(id) }).toEqual({ id, logins: 1, prior: true });
        }
    });

    it('이메일 소유의 근거가 아닌 기록과 이미 확인된 계정의 기록은 종전대로 지운다', async () => {
        expect(await loginsOf(user.password)).toBe(1); // 보존 기간 안의 것만
        expect(await loginsOf(user.sso)).toBe(0);
        expect(await loginsOf(user.verified)).toBe(0);
    });

    it('계정이 확인되면 남겨 둔 기록도 다음 정리 때 지워진다', async () => {
        await mockPool.query('UPDATE users SET email_verified_at = NOW() WHERE id = $1', [user.unverified]);
        await purgeLoginAudit(mockPool, RETENTION_DAYS);
        expect(await loginsOf(user.unverified)).toBe(0);
        expect(await loginsOf(user.exchange)).toBe(1);
    });
});
