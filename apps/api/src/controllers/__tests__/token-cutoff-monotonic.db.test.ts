/**
 * 토큰 무효화 시각(users.tokens_valid_after)은 뒤로 가지 않는다(보안 점검 H-1)
 * — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * 폐기가 다음 초 경계로 올려 둔 시각을, 폐기된 refresh 를 다시 보내는 것만으로 "지금"으로 되돌릴 수 있으면 같은 초에 발급해 둔
 * 토큰이 되살아난다. 재사용 탐지 자체도 같은 초에 발급된 토큰을 남기지 않아야 하고, 이미 끊긴 토큰을 다시 보내는 것으로
 * 새로 로그인한 사용자를 로그아웃시킬 수 없어야 한다.
 */
import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { Client, Pool } from 'pg';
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
import { updateUserInvalidatingTokens } from '../../data/user-manager-token-invalidation';
import { createAuthController } from '../auth.controller';

/** 소셜 첫 가입 확인 화면에서 받은 것 */
const SIGNUP = { birthDate: '1990-01-01', consentLocale: 'ko' };

const describeOrSkip = CONN ? describe : describe.skip;
const PASSWORD = 'Secure@123';
const CHANGED = 'Changed@456';

describeOrSkip('토큰 무효화 시각은 앞으로만 간다 (실제 Postgres)', () => {
    let app: express.Express;
    const created: string[] = [];

    const signUp = async (name: string) => {
        const email = `${name}-${TAG}@example.com`;
        const r = await getAuthService().register({ email, password: PASSWORD });
        created.push(r.user!.id);
        return { id: r.user!.id, email };
    };
    const login = async (email: string, password = PASSWORD) => (await request(app).post('/api/auth/login').send({ email, password, returnRefreshToken: true })).body.data as { token: string; refreshToken: string };
    const refresh = (refreshToken: string) => request(app).post('/api/auth/refresh').send({ refreshToken });
    const works = async (token: string) => (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`)).body?.data?.user != null;
    const cutoff = async (id: string) => (await mockPool.query('SELECT tokens_valid_after FROM users WHERE id = $1', [id])).rows[0].tokens_valid_after as Date | null;
    const setCutoff = (id: string, at: Date) => mockPool.query('UPDATE users SET tokens_valid_after = $1 WHERE id = $2', [at, id]);
    const startOfNextSecond = () => new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000) + 5));
    /**
     * 무효화 시각을 정하는 동안 시계를 붙잡는다 — 폐기는 저장이 초 경계를 넘기면 시각을 다시 올리므로, 벽시계로는 몇 번 올렸는지가
     * 실행 시점에 달린다. 정한 시각이 지나기를 기다리기 시작하면(미확인 계정 폐기) 놓아 준다.
     * @param crossSecond 무효화 시각을 저장하는 동안 초가 한 번 넘어가게 한다
     */
    const holdClock = (at: number, crossSecond: boolean) => {
        let now = at;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        const real = Client.prototype.query as (...a: unknown[]) => unknown;
        jest.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
            const sql = String(args[0]);
            if (crossSecond && /^\s*UPDATE users SET[^]*tokens_valid_after = /.test(sql)) { crossSecond = false; now += 1_000; }
            if (/^SELECT tokens_valid_after/.test(sql)) clock.mockRestore();
            return real.apply(this, args);
        } as never);
    };
    /** 폐기가 무효화 시각을 적은 직후(확인됨으로 적기 전)에 끼어든다 */
    const afterCut = (during: () => Promise<unknown>) => {
        const real = mockPool.query.bind(mockPool) as (...a: unknown[]) => Promise<unknown>;
        let done = false;
        return jest.spyOn(mockPool, 'query').mockImplementation((async (...args: unknown[]) => {
            const result = await real(...args);
            if (!done && /^\s*UPDATE users SET password_hash/.test(String(args[0]))) { done = true; await during(); }
            return result;
        }) as never);
    };

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 6 });
        await getUserManager().ensureReady().catch(() => undefined);
        app = express();
        app.use(cookieParser());
        app.use(express.json());
        app.use('/api/auth', createAuthController(0));
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
        await mockPool.query('DELETE FROM users WHERE id = ANY($1::text[])', [created]);
        await mockPool.end();
    });

    it('폐기 도중에 이미 회전된 refresh 를 다시 보내도, 같은 초에 받아 둔 토큰은 되살아나지 않는다', async () => {
        const { id, email } = await signUp('replay-mid');
        const first = await login(email);
        await startOfNextSecond();
        const live = (await refresh(first.refreshToken)).body.data as { token: string; refreshToken: string };
        afterCut(async () => { expect((await refresh(first.refreshToken)).status).toBe(401); });

        const owner = await getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP);

        expect((await refresh(live.refreshToken)).status).toBe(401);
        expect(await works(live.token)).toBe(false);
        expect(await works(owner.token!)).toBe(true);
        expect((await mockPool.query('SELECT email_verified_at FROM users WHERE id = $1', [id])).rows[0].email_verified_at).not.toBeNull();
    });

    describe.each<[string, (id: string) => Promise<unknown>]>([
        ['비밀번호 변경', (id) => getUserManager().changePassword(id, 'Changed@456', new Date(Date.now() + 60_000))],
        ['관리자 비밀번호 초기화', (id) => getUserManager().updateUser(id, { password: 'Changed@456' })],
        ['부팅 관리자 승격', (id) => updateUserInvalidatingTokens(id, { updated_at: new Date().toISOString() })],
        ['미확인 계정 폐기', (id) => getUserManager().resetUnverifiedAccount(id, async () => undefined)],
    ])('%s', (_name, write) => {
        /** 더 뒤로 정해 둔 시각이 폐기 뒤에 얼마나 움직였는가(ms) */
        const moved = async (crossSecond: boolean) => {
            const { id } = await signUp(`keep-${randomUUID().slice(0, 6)}`);
            const at = Date.now();
            const later = new Date(at + 3_000);
            await setCutoff(id, later);
            holdClock(at, crossSecond);
            await write(id);
            return (await cutoff(id))!.getTime() - later.getTime();
        };

        it('더 뒤로 정해 둔 시각을 앞당기지 않고, 같은 초에 두 번 끊어도 값은 달라진다(H-10)', async () => {
            expect(await moved(false)).toBe(1);
        });

        it('저장하는 동안 초가 넘어가 다시 올려도 앞으로만 간다', async () => {
            expect(await moved(true)).toBeGreaterThan(1);
        });
    });

    it('부팅 때 관리자로 올리면 같은 초에 발급된 토큰도 끊긴다', async () => {
        const { id, email } = await signUp('boot-same-second');
        await startOfNextSecond();
        const { token } = await login(email);
        expect(await works(token)).toBe(true);
        await updateUserInvalidatingTokens(id, { role: 'admin', updated_at: new Date().toISOString() });
        expect(await works(token)).toBe(false);
    });

    /** 폐기가 무효화 시각을 적은 직후에 누가 그 시각을 1분 전으로 앞당긴다 — 저장이 초 경계를 넘기는지는 시계를 붙잡아 정한다 */
    const loweredDuringReset = async (name: string, crossSecond: boolean) => {
        const { id, email } = await signUp(name);
        const old = await login(email);
        afterCut(() => mockPool.query('UPDATE users SET tokens_valid_after = NOW() - INTERVAL \'1 minute\' WHERE id = $1', [id]));
        holdClock(Date.now(), crossSecond);
        const verifiedAt = async () => (await mockPool.query('SELECT email_verified_at FROM users WHERE id = $1', [id])).rows[0].email_verified_at as Date | null;
        return { old, verifiedAt, signIn: getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP) };
    };

    it('확인됨으로 적기 전에 무효화 시각이 앞당겨져 있으면 로그인을 거절하고 미확인으로 남긴다', async () => {
        const { verifiedAt, signIn } = await loweredDuringReset('lowered', false);
        await expect(signIn).rejects.toThrow('무효화');
        expect(await verifiedAt()).toBeNull();
    });

    it('앞당겨진 뒤 폐기가 시각을 다시 올렸으면(저장이 초 경계를 넘김) 로그인되고, 옛 토큰은 죽어 있다', async () => {
        const { old, verifiedAt, signIn } = await loweredDuringReset('lowered-again', true);
        const owner = await signIn;
        expect(await verifiedAt()).not.toBeNull();
        expect(await works(old.token)).toBe(false);
        expect((await refresh(old.refreshToken)).status).toBe(401);
        expect(await works(owner.token!)).toBe(true);
    });

    it('재사용이 드러나면 같은 초에 갱신해 둔 토큰도 끊고, 바로 다시 로그인한 사용자는 통한다', async () => {
        const { email } = await signUp('reuse-same-second');
        const stolen = await login(email);
        await startOfNextSecond();
        const thief = (await refresh(stolen.refreshToken)).body.data as { token: string; refreshToken: string };
        expect((await refresh(stolen.refreshToken)).status).toBe(401); // 주인이 옛 토큰을 보내 재사용이 드러난다

        const owner = await login(email); // 같은 초에 다시 로그인한다

        expect(await works(thief.token)).toBe(false);
        expect((await refresh(thief.refreshToken)).status).toBe(401);
        expect(await works(owner.token)).toBe(true);
        expect((await refresh(owner.refreshToken)).status).toBe(200);
    });

    it('비밀번호를 바꾸면 같은 초에 발급된 다른 기기의 토큰도 끊기고, 바꾼 기기가 받은 토큰은 통한다(H-10)', async () => {
        const { email } = await signUp('change-same-second');
        const first = await login(email);
        await startOfNextSecond();
        const other = (await refresh(first.refreshToken)).body.data as { token: string; refreshToken: string };

        const changed = await request(app).put('/api/auth/password').set('Authorization', `Bearer ${other.token}`)
            .send({ currentPassword: PASSWORD, newPassword: CHANGED });

        expect(changed.status).toBe(200);
        expect(await works(other.token)).toBe(false);
        expect((await refresh(other.refreshToken)).status).toBe(401);
        expect(await works(changed.body.data.token)).toBe(true);
        expect((await refresh(changed.body.data.refreshToken)).status).toBe(200);
        expect(Object.keys(changed.body.data).sort()).toEqual(['refreshToken', 'success', 'token']);
    });

    it('관리자가 비밀번호를 초기화하면 같은 초에 발급된 토큰도 끊기고, 새 비밀번호로 바로 로그인된다(H-10)', async () => {
        const { id, email } = await signUp('reset-same-second');
        const first = await login(email);
        await startOfNextSecond();
        const live = (await refresh(first.refreshToken)).body.data as { token: string; refreshToken: string };

        await getUserManager().updateUser(id, { password: CHANGED });
        const owner = await login(email, CHANGED);

        expect(await works(live.token)).toBe(false);
        expect((await refresh(live.refreshToken)).status).toBe(401);
        expect(await works(owner.token)).toBe(true);
        expect((await refresh(owner.refreshToken)).status).toBe(200);
    });

    it('재사용 직후 OAuth 로 다시 들어온 확인된 사용자의 토큰도 통한다', async () => {
        const { id, email } = await signUp('reuse-oauth');
        await mockPool.query('UPDATE users SET email_verified_at = NOW() WHERE id = $1', [id]);
        const first = await login(email);
        await startOfNextSecond();
        await refresh(first.refreshToken);
        expect((await refresh(first.refreshToken)).status).toBe(401);
        const owner = await getAuthService().findOrCreateOAuthUser(email, 'google', email, SIGNUP);
        expect(await works(owner.token!)).toBe(true);
    });

    it('이미 끊긴 refresh 를 다시 보내는 것으로 새로 로그인한 사용자를 로그아웃시킬 수 없다', async () => {
        const { id, email } = await signUp('replay-after');
        const old = await login(email);
        await refresh(old.refreshToken);
        expect((await refresh(old.refreshToken)).status).toBe(401);
        const owner = await login(email);
        const before = await cutoff(id);
        await startOfNextSecond();

        for (let i = 0; i < 3; i++) expect((await refresh(old.refreshToken)).status).toBe(401);

        expect(await cutoff(id)).toEqual(before);
        expect(await works(owner.token)).toBe(true);
    });
});
