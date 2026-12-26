/**
 * 미확인 셀프 가입 계정에 OAuth 로그인이 붙을 때(보안 점검 A1-1) — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * 남의 주소로 먼저 가입해 둔 사람이 심은 자격증명이, 주인의 첫 OAuth 로그인 뒤에도 살아 있으면 계정을 빼앗긴다.
 *  ① 미확인 행: 옛 비밀번호 로그인 실패 · 옛 refresh 거절 · 미리 받아 둔 교환 코드 거절 · API 키 폐기 · 그 뒤에 ADMIN_EMAILS 승격
 *  ② 두 번째 OAuth 로그인부터는 아무것도 폐기하지 않는다(확인됨으로 기록)
 *  ③ 확인된 행(관리자가 만든 계정): 비밀번호·API 키 유지
 *  ④ 콜백 두 개가 동시에 와도 폐기는 한 번
 *  ⑤ 237 이전부터 관리자였던 행(미확인)도 잠기지 않는다 — OAuth 로는 계속 들어오고, 비밀번호로만 쓰면 아무것도 바뀌지 않는다
 */
import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

const CONN = process.env.TEST_DATABASE_URL;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);
const ADMIN_EMAIL = `owner-${TAG}@example.com`;
process.env.ADMIN_EMAILS = ADMIN_EMAIL;

let mockPool: Pool;
jest.mock('../../data/models/unified-database', () => ({
    ...jest.requireActual('../../data/models/unified-database'),
    getPool: () => mockPool,
}));
const mockLogAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: (...a: unknown[]) => mockLogAudit(...a) }) }));

import { getAuthService } from '../../services/AuthService';
import { getUserManager } from '../../data/user-manager';
import { getConfig } from '../../config/env';
import { createAuthController } from '../auth.controller';
import { mobileExchangeUrl } from '../auth-oauth-helpers';

/** 소셜 첫 가입 확인 화면에서 받은 것 */
const SIGNUP = { birthDate: '1990-01-01', consentLocale: 'ko' };

const describeOrSkip = CONN ? describe : describe.skip;
const PASSWORD = 'Secure@123';

describeOrSkip('미확인 계정에 붙는 OAuth 로그인 (실제 Postgres)', () => {
    let app: express.Express;
    const created: string[] = [];

    const keysOf = async (userId: string) => (await mockPool.query('SELECT id FROM user_api_keys WHERE user_id = $1', [userId])).rows.length;
    const rowOf = async (userId: string) => (await mockPool.query('SELECT role, email_verified_at FROM users WHERE id = $1', [userId])).rows[0];
    const addKey = (userId: string) => mockPool.query(
        `INSERT INTO user_api_keys (id, user_id, key_hash, last_4, name) VALUES ($1, $2, $1, '0000', 'k')`, [`key-${randomUUID()}`, userId]);
    /** 10초 전에 발급된 refresh — 무효화 기준은 초 단위라 같은 초 발급과 섞이지 않게 한다 */
    const oldRefresh = (userId: string) => jwt.sign(
        { userId, email: 'x@example.com', role: 'user', type: 'refresh', iat: Math.floor(Date.now() / 1000) - 10 },
        getConfig().jwtSecret, { expiresIn: '7d', jwtid: randomUUID() });
    const signUp = async (email: string) => {
        const r = await getAuthService().register({ email, password: PASSWORD });
        expect(r.success).toBe(true);
        created.push(r.user!.id);
        return r.user!.id;
    };
    const revokedAudits = () => mockLogAudit.mock.calls.filter(([a]) => a.action === 'user.unverified_credentials_revoked');

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 6 });
        await getUserManager().ensureReady().catch(() => undefined);
        app = express();
        app.use(cookieParser());
        app.use(express.json());
        app.use('/api/auth', createAuthController(0));
    });
    beforeEach(() => mockLogAudit.mockClear());
    afterAll(async () => {
        await mockPool.query('DELETE FROM users WHERE id = ANY($1::text[])', [created]);
        await mockPool.end();
    });

    it('① 먼저 심은 비밀번호·refresh·교환 코드·API 키가 모두 못 쓰게 되고, 그 뒤에 승격한다', async () => {
        const id = await signUp(ADMIN_EMAIL);
        await addKey(id);
        await addKey(id);
        const refreshToken = oldRefresh(id);
        const plantedCode = (await mobileExchangeUrl(id, 'google')).split('code=')[1];
        expect((await rowOf(id)).email_verified_at).toBeNull();
        // 심어 둔 자격증명이 원래는 통한다(이 시험이 다른 이유로 통과하지 않게)
        expect((await getAuthService().login({ email: ADMIN_EMAIL, password: PASSWORD })).success).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 1100)); // 교환 코드 발급과 폐기가 다른 초가 되게

        const oauth = await getAuthService().findOrCreateOAuthUser(ADMIN_EMAIL, 'google', ADMIN_EMAIL, SIGNUP);

        expect(oauth.user).toMatchObject({ id, role: 'admin' });
        expect((await getAuthService().login({ email: ADMIN_EMAIL, password: PASSWORD })).success).toBe(false);
        expect((await request(app).post('/api/auth/refresh').send({ refreshToken })).status).toBe(401);
        expect((await request(app).post('/api/auth/mobile/exchange').send({ code: plantedCode })).status).toBe(401);
        expect(await keysOf(id)).toBe(0);
        const row = await rowOf(id);
        expect(row.role).toBe('admin');
        expect(row.email_verified_at).not.toBeNull();
        expect(revokedAudits()).toHaveLength(1);
        expect(revokedAudits()[0][0]).toMatchObject({ userId: id, details: { provider: 'google', revokedApiKeys: 2 } });
    });

    it('② 확인된 뒤의 OAuth 로그인은 새로 만든 API 키·refresh 를 건드리지 않는다', async () => {
        const email = `second-${TAG}@example.com`;
        const id = await signUp(email);
        await getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP);
        await addKey(id);
        const { tokens_valid_after: before } = (await getUserManager().getUserById(id))!;
        mockLogAudit.mockClear();
        await getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP);
        expect(await keysOf(id)).toBe(1);
        expect((await getUserManager().getUserById(id))!.tokens_valid_after).toBe(before);
        expect(revokedAudits()).toHaveLength(0);
    });

    it('③ 관리자가 만든(확인된) 계정은 비밀번호·API 키를 유지한다', async () => {
        const email = `made-by-admin-${TAG}@example.com`;
        const user = await getUserManager().createUser({ email, password: PASSWORD, emailVerified: true });
        created.push(user!.id);
        await addKey(user!.id);
        await getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP);
        expect((await getAuthService().login({ email, password: PASSWORD })).success).toBe(true);
        expect(await keysOf(user!.id)).toBe(1);
        expect(revokedAudits()).toHaveLength(0);
    });

    it('④ 콜백 두 개가 동시에 와도 폐기·감사는 한 번이다', async () => {
        const email = `race-${TAG}@example.com`;
        await signUp(email);
        const results = await Promise.all([
            getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP),
            getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP),
        ]);
        expect(results.every((r) => r.success)).toBe(true);
        expect(revokedAudits()).toHaveLength(1);
    });

    /** 237 이전부터 있던 관리자 — 역할은 관리자인데 이메일은 미확인이다 */
    const existingAdmin = async (name: string) => {
        const email = `${name}-${TAG}@example.com`;
        const user = await getUserManager().createUser({ email, password: PASSWORD, role: 'admin' });
        created.push(user!.id);
        await addKey(user!.id);
        return { id: user!.id, email };
    };

    it('⑤ OAuth 로 쓰던 기존 관리자는 옛 비밀번호·API 키만 잃고 관리자로 계속 들어온다', async () => {
        const { id, email } = await existingAdmin('oauth-admin');
        await mockPool.query(`INSERT INTO audit_logs (action, user_id, details) VALUES ('login.succeeded', $1, '{"method":"oauth","provider":"google"}')`, [id]);
        await mockPool.query(`INSERT INTO agent_task_schedules (id, user_id, goal, interval_seconds, next_run_at) VALUES ($1, $1, 'g', 3600, NOW() + INTERVAL '1 hour')`, [id]);
        for (let i = 0; i < 2; i++) {
            expect(await getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP)).toMatchObject({ success: true, user: { id, role: 'admin' } });
        }
        expect((await getAuthService().login({ email, password: PASSWORD })).success).toBe(false);
        expect(await keysOf(id)).toBe(0);
        expect((await mockPool.query('SELECT enabled FROM agent_task_schedules WHERE id = $1', [id])).rows[0].enabled).toBe(true);
        expect(revokedAudits()).toHaveLength(1);
    });

    it('⑤ 비밀번호로만 쓰는 기존 관리자는 비밀번호·API 키를 그대로 쓴다', async () => {
        const { id, email } = await existingAdmin('password-admin');
        for (let i = 0; i < 2; i++) {
            expect(await getAuthService().login({ email, password: PASSWORD })).toMatchObject({ success: true, user: { id, role: 'admin' } });
        }
        expect(await keysOf(id)).toBe(1);
        expect((await rowOf(id)).email_verified_at).toBeNull();
        expect(revokedAudits()).toHaveLength(0);
    });
});
