/**
 * 토큰 발급과 자격증명 폐기가 겹칠 때(보안 점검 G-3) — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * 폐기 전에 계정을 읽은 요청이 폐기 뒤에 토큰을 만들면, 그 토큰은 무효화 시각보다 늦게 발급돼 살아남는다. 발급하는 곳은 계정을
 * 읽기 전 시각을 iat 로 쓰고, 비밀번호 로그인은 발급 직전에 무효화 시각이 그대로인지 다시 본다.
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
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));

import { getAuthService } from '../../services/AuthService';
import { getUserManager } from '../../data/user-manager';
import { issueMobileExchangeRedirect } from '../auth-oauth-helpers';
import { createAuthController } from '../auth.controller';
import { createAuthOAuthController } from '../auth-oauth.controller';

const describeOrSkip = CONN ? describe : describe.skip;
const PASSWORD = 'Secure@123';
const NEW_PASSWORD = 'Changed@456';

describeOrSkip('토큰 발급과 폐기가 겹칠 때 (실제 Postgres)', () => {
    let app: express.Express;
    const created: string[] = [];

    const signUp = async (name: string) => {
        const email = `${name}-${TAG}@example.com`;
        const r = await getAuthService().register({ email, password: PASSWORD });
        created.push(r.user!.id);
        return { id: r.user!.id, email };
    };
    /** 조건에 맞는 첫 질의의 답을 받은 뒤 `during` 이 끝날 때까지 붙잡는다 — 옛 상태를 읽은 요청이 늦게 이어지는 상황 */
    const holdAfter = (match: (sql: string) => boolean, during: () => Promise<unknown>) => {
        const real = mockPool.query.bind(mockPool) as (...a: unknown[]) => Promise<unknown>;
        let held = false;
        return jest.spyOn(mockPool, 'query').mockImplementation((async (...args: unknown[]) => {
            const hit = !held && match(String(args[0]));
            if (hit) held = true;
            const result = await real(...args);
            if (hit) await during();
            return result;
        }) as never);
    };
    const startOfNextSecond = () => new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000) + 5));
    const readsUser = (sql: string) => /^SELECT \* FROM users WHERE id = \$1/.test(sql.trim());
    const ownerArrives = (id: string) => () => getUserManager().resetUnverifiedAccount(id, async () => undefined);
    const works = async (token: string) => (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`)).body?.data?.user != null;
    const login = (email: string, password = PASSWORD) => request(app).post('/api/auth/login').send({ email, password, returnRefreshToken: true });
    const refresh = (refreshToken: string) => request(app).post('/api/auth/refresh').send({ refreshToken });

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 6 });
        await getUserManager().ensureReady().catch(() => undefined);
        app = express();
        app.use(cookieParser());
        app.use(express.json());
        app.use('/api/auth', createAuthController(0));
        app.use('/api/auth', createAuthOAuthController(0));
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
        await mockPool.query('DELETE FROM users WHERE id = ANY($1::text[])', [created]);
        await mockPool.end();
    });

    it('비밀번호를 맞춘 뒤 발급 전에 폐기되면 로그인을 거절한다', async () => {
        const { id, email } = await signUp('login-mid');
        holdAfter((sql) => sql.startsWith('UPDATE users SET last_login'), ownerArrives(id));
        const res = await login(email);
        expect(res.status).toBe(401);
        expect(res.body.data?.token).toBeUndefined();
    });

    it('마지막 확인을 지난 뒤 폐기돼도 그때 만든 access·refresh 는 거부된다', async () => {
        const { id, email } = await signUp('login-late');
        holdAfter(readsUser, ownerArrives(id));
        const res = await login(email);
        expect(res.status).toBe(200);
        expect(await works(res.body.data.token)).toBe(false);
        expect((await refresh(res.body.data.refreshToken)).status).toBe(401);
        expect(res.body.data.issuedAtSec).toBeUndefined(); // 내부 값은 응답에 싣지 않는다
    });

    it('refresh 가 계정을 읽은 뒤 폐기돼도 새로 준 토큰은 거부된다', async () => {
        const { id, email } = await signUp('refresh-late');
        const first = (await login(email)).body.data;
        holdAfter(readsUser, ownerArrives(id));
        const res = await refresh(first.refreshToken);
        expect(res.status).toBe(200);
        expect(await works(res.body.data.token)).toBe(false);
        expect((await refresh(res.body.data.refreshToken)).status).toBe(401);
    });

    it('교환 코드가 계정을 읽은 뒤 폐기돼도 새로 준 토큰은 거부된다', async () => {
        const { id } = await signUp('exchange-late');
        let target = '';
        await issueMobileExchangeRedirect({ redirect: (url: string) => { target = url; } } as unknown as express.Response, id, 'google');
        const code = new URL(target).searchParams.get('code');
        holdAfter(readsUser, ownerArrives(id));
        const res = await request(app).post('/api/auth/mobile/exchange').send({ code });
        expect(res.status).toBe(200);
        expect(await works(res.body.data.token)).toBe(false);
        expect((await refresh(res.body.data.refreshToken)).status).toBe(401);
    });

    it('현재 비밀번호를 맞춘 뒤 폐기되면 새 비밀번호를 심지 못한다', async () => {
        const { id, email } = await signUp('change-mid');
        holdAfter((sql) => sql.startsWith('UPDATE users SET last_login'), ownerArrives(id));
        const result = await getAuthService().changePassword({ userId: id, currentEmail: email, currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
        expect(result.success).toBe(false);
        jest.restoreAllMocks();
        expect((await login(email, NEW_PASSWORD)).status).toBe(401);
    });

    // 저장이 초 경계를 넘기면 무효화 시각을 다시 올린다 — 그때 다른 쪽의 폐기를 덮어 없던 일로 만들지 않아야 한다
    it.each<[string, () => Promise<unknown>]>([
        ['같은 초에', async () => undefined],
        ['초 경계를 넘기며', () => startOfNextSecond()],
    ])('바꾼 기기가 새 토큰을 기다리는 사이 %s 계정이 폐기되면 새 토큰을 주지 않는다(H-10)', async (_name, then) => {
        const { id, email } = await signUp(`change-wait-${randomUUID().slice(0, 6)}`);
        const before = (await login(email)).body.data;
        await startOfNextSecond();
        holdAfter((sql) => sql.startsWith('UPDATE users SET password_hash'), async () => { await ownerArrives(id)(); await then(); });
        const changed = await request(app).put('/api/auth/password').set('Authorization', `Bearer ${before.token}`)
            .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
        expect(changed.status).toBe(200);
        expect(changed.body.data).toEqual({ success: true });
    });

    it('이미 다음 초로 정해진 무효화를 기다리는 사이 같은 초에 폐기돼도 로그인을 거절한다(H-10)', async () => {
        const { id, email } = await signUp('login-wait');
        await startOfNextSecond();
        await mockPool.query('UPDATE users SET tokens_valid_after = $1 WHERE id = $2', [new Date((Math.floor(Date.now() / 1000) + 1) * 1000), id]);
        holdAfter((sql) => sql.startsWith('UPDATE users SET last_login'), ownerArrives(id));
        const res = await login(email);
        expect(res.status).toBe(401);
        expect(res.body.data?.token).toBeUndefined();
    });

    it('비밀번호를 바꾼 기기는 새 토큰을 받고, 바로 다시 로그인해도 된다', async () => {
        const { email } = await signUp('change-ok');
        const before = (await login(email)).body.data;
        const changed = await request(app).put('/api/auth/password').set('Authorization', `Bearer ${before.token}`)
            .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
        expect(changed.status).toBe(200);
        expect(await works(changed.body.data.token)).toBe(true);
        const again = await login(email, NEW_PASSWORD);
        expect(again.status).toBe(200);
        expect(await works(again.body.data.token)).toBe(true);
        expect((await refresh(again.body.data.refreshToken)).status).toBe(200);
    });
});
