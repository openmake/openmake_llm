/**
 * 현재 비밀번호 없이 새 비밀번호 정하기 — 비밀번호가 폐기됐거나 소셜 로그인으로 가입한 계정이 방금 끝난 OAuth 로그인으로 본인을
 * 확인하고 정한다. 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip), 감사 기록도 실물이다.
 */
import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

const CONN = process.env.TEST_DATABASE_URL;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);

let mockPool: Pool;
jest.mock('../../data/models/unified-database', () => ({
    ...jest.requireActual('../../data/models/unified-database'),
    getPool: () => mockPool,
}));

import { generateToken } from '../../auth';
import { REAUTH } from '../../config/rate-limits';
import { getAuthService } from '../../services/AuthService';
import { getUserManager, type PublicUser } from '../../data/user-manager';
import { errorHandler } from '../../utils/error-handler';
import { createAuthController } from '../auth.controller';

/** 소셜 첫 가입 확인 화면에서 받은 것 */
const SIGNUP = { birthDate: '1990-01-01', consentLocale: 'ko' };

const describeOrSkip = CONN ? describe : describe.skip;
const PASSWORD = 'Secure@123';
const NEW_PASSWORD = 'Changed@456';

describeOrSkip('소셜 로그인으로 확인하고 새 비밀번호 정하기 (실제 Postgres)', () => {
    let app: express.Express;
    const created: string[] = [];

    /** 소셜 로그인으로 가입한 계정 — 비밀번호 기록이 없다 */
    const oauthUser = async (name: string) => {
        const email = `${name}-${TAG}@example.com`;
        const r = await getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP);
        created.push(r.user!.id);
        return { user: r.user!, email, token: r.token! };
    };
    const put = (token: string, body: object) => request(app).put('/api/auth/password').set('Authorization', `Bearer ${token}`).send(body);
    const options = async (token: string) => (await request(app).get('/api/auth/password').set('Authorization', `Bearer ${token}`)).body.data;
    const login = (email: string, password: string) => request(app).post('/api/auth/login').send({ email, password, returnRefreshToken: true });
    const works = async (token: string) => (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`)).body?.data?.user != null;
    const passwordHash = async (id: string) => (await mockPool.query('SELECT password_hash FROM users WHERE id = $1', [id])).rows[0].password_hash;
    const audited = async (id: string, action: string) => {
        for (let i = 0; i < 100; i++) {
            const { rows } = await mockPool.query('SELECT details FROM audit_logs WHERE resource_id = $1 AND action = $2', [id, action]);
            if (rows.length) return rows;
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return [];
    };

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 6 });
        await getUserManager().ensureReady().catch(() => undefined);
        app = express();
        app.use(cookieParser());
        app.use(express.json());
        app.use('/api/auth', createAuthController(0));
        app.use(errorHandler);
    });
    afterEach(() => { jest.restoreAllMocks(); });
    afterAll(async () => {
        await mockPool.query('DELETE FROM audit_logs WHERE resource_id = ANY($1::text[]) OR user_id = ANY($1::text[])', [created]);
        await mockPool.query('DELETE FROM users WHERE id = ANY($1::text[])', [created]);
        await mockPool.end();
    });

    it('방금 소셜 로그인했으면 현재 비밀번호 없이 정하고, 옛 토큰은 끊기고 새 비밀번호로 로그인된다', async () => {
        const { user, email, token } = await oauthUser('fresh');
        expect(await options(token)).toEqual({ currentPasswordRequired: false, recentOAuthLogin: true });

        const res = await put(token, { newPassword: NEW_PASSWORD });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ success: true, token: expect.any(String), refreshToken: expect.any(String) });
        expect(await works(token)).toBe(false);
        expect(await works(res.body.data.token)).toBe(true);
        expect((await login(email, NEW_PASSWORD)).status).toBe(200);
        expect(await audited(user.id, 'password.changed')).toEqual([{ details: expect.objectContaining({ method: 'recent_oauth_login' }) }]);
    });

    it('한 번 정한 뒤에는 소셜 로그인만으로 다시 바꾸지 못한다', async () => {
        const { user, email, token } = await oauthUser('twice');
        expect((await put(token, { newPassword: NEW_PASSWORD })).status).toBe(200);
        await audited(user.id, 'password.changed');

        const again = (await getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP)).token!;
        expect(await options(again)).toEqual({ currentPasswordRequired: true, recentOAuthLogin: false });
        const res = await put(again, { newPassword: 'Another@789' });
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('PASSWORD_REQUIRED');
        expect((await login(email, NEW_PASSWORD)).status).toBe(200);
    });

    it('이메일 주인이 소셜 로그인을 처음 붙여 이전 비밀번호가 폐기된 계정도 정할 수 있다', async () => {
        const email = `revoked-${TAG}@example.com`;
        const { user } = await getAuthService().register({ email, password: PASSWORD });
        created.push(user!.id);
        await mockPool.query(`INSERT INTO audit_logs (action, user_id, resource_type, resource_id) VALUES ('user.register', $1, 'user', $1)`, [user!.id]);
        const owner = (await getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP)).token!;
        expect((await login(email, PASSWORD)).status).toBe(401);
        expect(await audited(user!.id, 'user.unverified_credentials_revoked')).toHaveLength(1);

        expect(await options(owner)).toEqual({ currentPasswordRequired: false, recentOAuthLogin: true });
        expect((await put(owner, { newPassword: NEW_PASSWORD })).status).toBe(200);
        expect((await login(email, NEW_PASSWORD)).status).toBe(200);
    });

    it.each<[string, (user: PublicUser) => string]>([
        ['소셜 로그인에서 나오지 않은 토큰(갱신 등)', (user) => generateToken(user)],
        ['창이 지난 소셜 로그인', (user) => {
            const now = Date.now();
            jest.spyOn(Date, 'now').mockReturnValue(now - REAUTH.OAUTH_LOGIN_WINDOW_MS - 2_000);
            const token = generateToken(user, undefined, { oauthLogin: true });
            jest.restoreAllMocks();
            return token;
        }],
    ])('%s 으로는 정하지 못한다', async (_name, issue) => {
        const { user } = await oauthUser(`stale-${randomUUID().slice(0, 6)}`);
        const before = await passwordHash(user.id);
        const token = issue(user);
        expect(await works(token)).toBe(true);
        expect(await options(token)).toEqual({ currentPasswordRequired: false, recentOAuthLogin: false });
        const res = await put(token, { newPassword: NEW_PASSWORD });
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('REAUTH_REQUIRED');
        expect(await passwordHash(user.id)).toBe(before);
    });

    it('다른 계정의 소셜 로그인 토큰은 확인으로 치지 않는다', async () => {
        const target = await oauthUser('target');
        const other = await oauthUser('other');
        const before = await passwordHash(target.user.id);
        await expect(getAuthService().changePassword({ userId: target.user.id, currentEmail: target.email, newPassword: NEW_PASSWORD, token: other.token }))
            .rejects.toMatchObject({ statusCode: 403, code: 'REAUTH_REQUIRED' });
        expect(await passwordHash(target.user.id)).toBe(before);
    });

    it('비밀번호가 있는 계정은 비밀번호 없이 바꾸지 못하고, 맞는 현재 비밀번호로는 종전대로 바꾼다', async () => {
        const email = `known-${TAG}@example.com`;
        const signedUp = await request(app).post('/api/auth/register')
            .send({ username: `known-${TAG}`, email, password: PASSWORD, birthDate: '1990-01-01', agreedToTerms: true, agreedToPrivacy: true });
        const id = signedUp.body.data.user.id;
        created.push(id);
        await audited(id, 'user.register');
        const token = (await login(email, PASSWORD)).body.data.token;
        expect(await options(token)).toEqual({ currentPasswordRequired: true, recentOAuthLogin: false });
        const refused = await put(token, { newPassword: NEW_PASSWORD });
        expect([refused.status, refused.body.error.code]).toEqual([403, 'PASSWORD_REQUIRED']);
        expect((await put(token, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(200);
        expect((await audited(id, 'password.changed'))[0].details).toMatchObject({ method: 'password' });
    });

    // 확인을 마친 세션이 저장 직전에 끊기면(이메일 주인의 폐기, 다른 기기의 변경) 그 세션이 새 비밀번호를 심지 못해야 한다
    it('확인한 뒤 저장하기 전에 세션이 끊기면 정하지 못한다', async () => {
        const { user, email, token } = await oauthUser('cut-mid');
        const real = mockPool.query.bind(mockPool) as (...a: unknown[]) => Promise<unknown>;
        let cut = false;
        jest.spyOn(mockPool, 'query').mockImplementation((async (...args: unknown[]) => {
            const result = await real(...args);
            if (!cut && String(args[0]).includes('FROM audit_logs')) {
                cut = true;
                await getUserManager().changePassword(user.id, 'Owner@Pass1');
            }
            return result;
        }) as never);
        const res = await put(token, { newPassword: NEW_PASSWORD });
        expect(cut).toBe(true);
        expect([res.status, res.body.error.code]).toEqual([403, 'REAUTH_REQUIRED']);
        jest.restoreAllMocks();
        expect((await login(email, NEW_PASSWORD)).status).toBe(401);
        expect((await login(email, 'Owner@Pass1')).status).toBe(200);
    });

    it('이미 끊긴 세션이 늦게 도착해도 정하지 못한다 — 끊긴 시각이 지난 뒤라도', async () => {
        const { user, email, token } = await oauthUser('cut-before');
        await getUserManager().changePassword(user.id, 'Owner@Pass1');
        await new Promise((resolve) => setTimeout(resolve, 1_100));
        // requireAuth 를 이미 지난 요청이 여기서 이어지는 상황
        await expect(getAuthService().changePassword({ userId: user.id, currentEmail: email, newPassword: NEW_PASSWORD, token }))
            .rejects.toMatchObject({ statusCode: 403, code: 'REAUTH_REQUIRED' });
        expect((await login(email, 'Owner@Pass1')).status).toBe(200);
    });

    it('비밀번호 규칙은 그대로 지킨다', async () => {
        const { token } = await oauthUser('weak');
        const res = await put(token, { newPassword: 'alllowercase1' });
        expect(res.status).toBe(400);
        expect((await put(token, { currentPassword: '', newPassword: NEW_PASSWORD })).status).toBe(400);
    });
});
