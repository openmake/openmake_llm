/**
 * 연결된 로그인 보기·끊기(/api/auth/identities) — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip), 감사 기록도 실물이다.
 *
 *  ① 본인 것만 보이고 끊긴다 — 요청으로 다른 계정을 고를 수 없다
 *  ② 마지막 로그인 수단은 끊지 못한다 — 비밀번호가 확인되지 않고, 로그인할 수 있는 다른 신원도 없을 때
 *  ③ 두 신원을 동시에 끊어도 하나는 남는다
 *  ④ 끊은 뒤 — 지금 로그인은 그대로이고, 같은 이메일로 다시 로그인하면 다시 연결된다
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
import { getAuthService } from '../../services/AuthService';
import { getUserManager, type PublicUser } from '../../data/user-manager';
import { listOAuthIdentities, unlinkOAuthIdentity, type OAuthProvider } from '../../data/oauth-identities';
import { errorHandler } from '../../utils/error-handler';
import { createAuthController } from '../auth.controller';
import { waitsForUserRow } from '../../__tests__/helpers/held-commit-pool';

/** 소셜 첫 가입 확인 화면에서 받은 것 */
const SIGNUP = { birthDate: '1990-01-01', consentLocale: 'ko' };

const describeOrSkip = CONN ? describe : describe.skip;
const ALL: OAuthProvider[] = ['google', 'github', 'kakao'];

describeOrSkip('연결된 로그인 보기·끊기 (실제 Postgres)', () => {
    let app: express.Express;
    const created: string[] = [];
    const mail = (name: string) => `${name}-${TAG}@example.com`;

    /** 소셜 로그인으로 가입한 계정 — 비밀번호 기록이 없다 */
    const oauthUser = async (name: string, ...providers: OAuthProvider[]) => {
        let user: PublicUser | undefined;
        for (const provider of providers) {
            user = (await getAuthService().findOrCreateOAuthUser(mail(name), provider, `${name}-${TAG}`, SIGNUP)).user!;
        }
        created.push(user!.id);
        return { id: user!.id, token: generateToken(user!) };
    };
    const setPassword = (id: string) => mockPool.query(
        `INSERT INTO audit_logs (action, user_id, resource_type, resource_id) VALUES ('password.changed', $1, 'user', $1)`, [id]);
    const list = (token: string) => request(app).get('/api/auth/identities').set('Authorization', `Bearer ${token}`);
    const unlink = (token: string, provider: string) => request(app).delete(`/api/auth/identities/${provider}`).set('Authorization', `Bearer ${token}`);
    const linked = async (id: string) => (await listOAuthIdentities(id)).map((i) => i.provider).sort();
    const audited = async (id: string) => {
        for (let i = 0; i < 100; i++) {
            const { rows } = await mockPool.query(`SELECT user_id, details FROM audit_logs WHERE resource_id = $1 AND action = 'user.oauth_identity_unlinked'`, [id]);
            if (rows.length) return rows;
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return [];
    };

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 8 });
        await getUserManager().ensureReady().catch(() => undefined);
        app = express();
        app.use(cookieParser());
        app.use(express.json());
        app.use('/api/auth', createAuthController(0));
        app.use(errorHandler);
    });
    beforeEach(() => { jest.spyOn(getAuthService(), 'getAvailableProviders').mockReturnValue(ALL); });
    afterEach(() => { jest.restoreAllMocks(); });
    afterAll(async () => {
        await mockPool.query('DELETE FROM audit_logs WHERE resource_id = ANY($1::text[]) OR user_id = ANY($1::text[])', [created]);
        await mockPool.query('DELETE FROM users WHERE id = ANY($1::text[])', [created]);
        await mockPool.end();
    });

    it('① 로그인하지 않으면 보지도 끊지도 못한다', async () => {
        expect((await request(app).get('/api/auth/identities')).status).toBe(401);
        expect((await request(app).delete('/api/auth/identities/google')).status).toBe(401);
    });

    it('① 본인의 제공자와 연결 시각만 보인다 — 제공자의 사용자 번호는 싣지 않는다', async () => {
        const mine = await oauthUser('mine', 'google', 'github');
        await oauthUser('other', 'kakao');
        const res = await list(mine.token);
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body.data).toEqual({
            identities: [
                { provider: 'google', connectedAt: expect.any(String), canDisconnect: true },
                { provider: 'github', connectedAt: expect.any(String), canDisconnect: true },
            ],
        });
        expect(Math.abs(Date.now() - Date.parse(res.body.data.identities[0].connectedAt))).toBeLessThan(60_000);
        expect(JSON.stringify(res.body)).not.toContain(`mine-${TAG}`);
    });

    it('① 끊으면 본인 것만 없어진다 — 같은 제공자를 쓰는 다른 계정은 그대로다', async () => {
        const mine = await oauthUser('cut', 'google', 'github');
        const other = await oauthUser('keep', 'google', 'github');
        const res = await unlink(mine.token, 'google');
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ provider: 'google' });
        expect(await linked(mine.id)).toEqual(['github']);
        expect(await linked(other.id)).toEqual(['github', 'google']);
        expect(await audited(mine.id)).toEqual([{ user_id: mine.id, details: expect.objectContaining({ provider: 'google' }) }]);
    });

    it('① 요청에 다른 계정을 적어도 본인 계정만 본다', async () => {
        const mine = await oauthUser('probe', 'google', 'github');
        const victim = await oauthUser('victim', 'google', 'kakao');
        const listed = await request(app).get('/api/auth/identities').query({ userId: victim.id }).set('Authorization', `Bearer ${mine.token}`);
        expect(listed.body.data.identities.map((i: { provider: string }) => i.provider)).toEqual(['google', 'github']);
        const res = await request(app).delete('/api/auth/identities/kakao').query({ userId: victim.id }).send({ userId: victim.id })
            .set('Authorization', `Bearer ${mine.token}`);
        expect(res.status).toBe(404);
        expect(await linked(victim.id)).toEqual(['google', 'kakao']);
        expect(await linked(mine.id)).toEqual(['github', 'google']);
    });

    it.each(['kakao', 'nope'])('① 연결되지 않은 제공자(%s)는 404', async (provider) => {
        const mine = await oauthUser(`none-${provider}`, 'google', 'github');
        expect((await unlink(mine.token, provider)).status).toBe(404);
        expect(await linked(mine.id)).toEqual(['github', 'google']);
    });

    it('② 비밀번호가 없고 신원이 하나뿐이면 끊지 못하고, 비밀번호를 정하면 끊을 수 있다', async () => {
        const mine = await oauthUser('last', 'google');
        expect((await list(mine.token)).body.data.identities).toEqual([expect.objectContaining({ provider: 'google', canDisconnect: false })]);
        const refused = await unlink(mine.token, 'google');
        expect(refused.status).toBe(409);
        expect(refused.body.error.code).toBe('LAST_LOGIN_METHOD');
        expect(await linked(mine.id)).toEqual(['google']);

        await setPassword(mine.id);
        expect((await list(mine.token)).body.data.identities).toEqual([expect.objectContaining({ canDisconnect: true })]);
        expect((await unlink(mine.token, 'google')).status).toBe(200);
        expect(await linked(mine.id)).toEqual([]);
    });

    it('② 남는 신원이 이 서버에 설정되지 않은 제공자면 로그인할 수 없으므로 끊지 못한다', async () => {
        const mine = await oauthUser('off', 'google', 'kakao');
        jest.spyOn(getAuthService(), 'getAvailableProviders').mockReturnValue(['google']);
        const byProvider = Object.fromEntries((await list(mine.token)).body.data.identities
            .map((i: { provider: string; canDisconnect: boolean }) => [i.provider, i.canDisconnect]));
        expect(byProvider).toEqual({ google: false, kakao: true });
        expect((await unlink(mine.token, 'google')).status).toBe(409);
        expect((await unlink(mine.token, 'kakao')).status).toBe(200);
        expect(await linked(mine.id)).toEqual(['google']);
    });

    it('③ 두 신원을 동시에 끊어도 하나는 남는다 — 뒤에 온 것은 앞의 커밋을 기다린다', async () => {
        const mine = await oauthUser('race', 'google', 'github');
        const holder = await mockPool.connect();
        try {
            await holder.query('BEGIN');
            await holder.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [mine.id]);
            await holder.query(`DELETE FROM user_oauth_identities WHERE user_id = $1 AND provider = 'google'`, [mine.id]);
            const second = unlinkOAuthIdentity(mine.id, 'github', ALL);
            await waitsForUserRow(mockPool);
            await holder.query('COMMIT');
            expect(await second).toBe('last_login_method');
        } finally { holder.release(); }
        expect(await linked(mine.id)).toEqual(['github']);
    });

    it('④ 끊어도 지금 로그인은 그대로이고, 같은 이메일로 다시 로그인하면 같은 계정에 다시 연결된다', async () => {
        const mine = await oauthUser('again', 'google', 'github');
        expect((await unlink(mine.token, 'google')).status).toBe(200);
        expect((await list(mine.token)).status).toBe(200);
        const back = await getAuthService().findOrCreateOAuthUser(mail('again'), 'google', `again-${TAG}`, SIGNUP);
        expect(back.user!.id).toBe(mine.id);
        expect(await linked(mine.id)).toEqual(['github', 'google']);
        await audited(mine.id); // 응답 뒤에 적는 기록이라, 정리(afterAll)보다 늦게 들어가 남지 않게 기다린다
    });
});
