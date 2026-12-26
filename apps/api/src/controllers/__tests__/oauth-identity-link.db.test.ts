/**
 * OAuth 신원으로 계정 찾기(user_oauth_identities, 마이그레이션 240) — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 *  ① 한 번 로그인한 신원은 제공자 쪽 이메일이 바뀌어도, 바뀐 이메일의 다른 계정이 있어도 쓰던 계정이다(합치지 않는다)
 *  ② 처음 온 신원은 이메일로 찾고 적어 둔다 — 제공자가 다르면 같은 계정에 함께 붙는다
 *  ③ 같은 제공자의 다른 신원이 같은 이메일로 오면 거절한다(주소를 이어받은 다른 사람)
 *  ④ 신원은 로그인 수단이다 — 미확인 계정의 폐기·관리자의 이메일 변경·계정 삭제 때 함께 없어진다
 *  ⑤ 동시에 온 콜백, 계정을 찾은 뒤에 바뀐 이메일
 */
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

const CONN = process.env.TEST_DATABASE_URL;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);
const ADMIN_EMAIL = `admin-${TAG}@example.com`;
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
import { linkOAuthIdentity, OAuthIdentityConflictError, type OAuthProvider } from '../../data/oauth-identities';

/** 소셜 첫 가입 확인 화면에서 받은 것 */
const SIGNUP = { birthDate: '1990-01-01', consentLocale: 'ko' };

const describeOrSkip = CONN ? describe : describe.skip;
const PASSWORD = 'Secure@123';

describeOrSkip('OAuth 신원으로 계정 찾기 (실제 Postgres)', () => {
    const mail = (name: string) => `${name}-${TAG}@example.com`;
    const sub = (name: string) => `${name}-${TAG}`;

    const login = async (email: string, subject: string, provider: OAuthProvider = 'google') => {
        const r = await getAuthService().findOrCreateOAuthUser(email, provider, subject, SIGNUP);
        expect(r).toMatchObject({ success: true, token: expect.any(String) });
        return r.user!;
    };
    const identities = async (userId: string) => (await mockPool.query(
        'SELECT provider, subject FROM user_oauth_identities WHERE user_id = $1 ORDER BY provider', [userId])).rows;
    const accountsAt = async (email: string) => (await mockPool.query('SELECT id FROM users WHERE email = $1', [email])).rows.map((r) => r.id);
    const makeVerified = async (email: string) => (await getUserManager().createUser({ email, password: PASSWORD, emailVerified: true }))!.id;

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 6 });
        await getUserManager().ensureReady().catch(() => undefined);
    });
    beforeEach(() => mockLogAudit.mockClear());
    afterAll(async () => {
        await mockPool.query('DELETE FROM users WHERE username LIKE $1', [`%-${TAG}@example.com`]);
        await mockPool.end();
    });

    it('① 제공자 쪽 이메일이 바뀌어도 쓰던 계정이고, 계정의 이메일은 그대로다', async () => {
        const first = await login(mail('before'), sub('moved'));
        const again = await login(mail('after'), sub('moved'));
        expect(again.id).toBe(first.id);
        expect(again.email).toBe(mail('before'));
        expect(await accountsAt(mail('after'))).toEqual([]);
        expect(await identities(first.id)).toEqual([{ provider: 'google', subject: sub('moved') }]);
    });

    it('① 바뀐 이메일의 다른 계정이 있어도 옮겨 가거나 합치지 않는다', async () => {
        const mine = await login(mail('mine'), sub('mine'));
        const other = await makeVerified(mail('other'));
        expect((await login(mail('other'), sub('mine'))).id).toBe(mine.id);
        expect(await accountsAt(mail('other'))).toEqual([other]);
        expect(await identities(other)).toEqual([]);
    });

    it('② 확인된 기존 계정에 이메일로 붙고, 다른 제공자의 신원도 같은 계정에 붙는다 — 자격증명은 그대로', async () => {
        const id = await makeVerified(mail('both'));
        expect((await login(mail('both'), sub('both-g'))).id).toBe(id);
        expect((await login(mail('both'), sub('both-h'), 'github')).id).toBe(id);
        expect(await identities(id)).toEqual([{ provider: 'github', subject: sub('both-h') }, { provider: 'google', subject: sub('both-g') }]);
        expect((await getAuthService().login({ email: mail('both'), password: PASSWORD })).success).toBe(true);
    });

    it('② 번호가 같아도 제공자가 다르면 다른 신원이다', async () => {
        const google = await login(mail('num-g'), sub('same-number'));
        const kakao = await login(mail('num-k'), sub('same-number'), 'kakao');
        expect(kakao.id).not.toBe(google.id);
    });

    it('③ 같은 제공자의 다른 신원이 같은 이메일로 오면 거절하고, 승격도 하지 않는다', async () => {
        const id = await makeVerified(ADMIN_EMAIL);
        await mockPool.query('INSERT INTO user_oauth_identities (provider, subject, user_id) VALUES ($1, $2, $3)', ['google', sub('owner'), id]);
        await expect(getAuthService().findOrCreateOAuthUser(ADMIN_EMAIL, 'google', sub('successor'), SIGNUP)).rejects.toBeInstanceOf(OAuthIdentityConflictError);
        expect(await identities(id)).toEqual([{ provider: 'google', subject: sub('owner') }]);
        expect((await getUserManager().getUserById(id))!.role).toBe('user');
        // 원래 주인은 그대로 들어온다 — 제공자가 확인한 이메일이 관리자 목록에 있으니 승격된다
        expect(await login(ADMIN_EMAIL, sub('owner'))).toMatchObject({ id, role: 'admin' });
    });

    it('④ 미확인 계정을 폐기할 때 적혀 있던 신원도 지우고, 주인의 신원만 남는다', async () => {
        const { user } = await getAuthService().register({ email: mail('planted'), password: PASSWORD });
        await mockPool.query('INSERT INTO user_oauth_identities (provider, subject, user_id) VALUES ($1, $2, $3), ($4, $5, $3)',
            ['google', sub('planter-g'), user!.id, 'github', sub('planter-h')]);
        expect((await login(mail('planted'), sub('owner-g'))).id).toBe(user!.id);
        expect(await identities(user!.id)).toEqual([{ provider: 'google', subject: sub('owner-g') }]);
        expect((await getAuthService().login({ email: mail('planted'), password: PASSWORD })).success).toBe(false);
        expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.unverified_credentials_revoked', userId: user!.id }));
    });

    it('④ 관리자가 이메일을 바꾸면 신원이 풀려 새 이메일을 따라간다 — 같은 값을 다시 저장하면 그대로', async () => {
        const user = await login(mail('handover'), sub('leaver'));
        await getUserManager().updateUser(user.id, { email: mail('handover'), role: 'user' });
        await getUserManager().updateUser(user.id, { role: 'user' });
        expect(await identities(user.id)).toHaveLength(1);

        await getUserManager().updateUser(user.id, { email: mail('successor') });
        expect(await identities(user.id)).toEqual([]);
        expect((await login(mail('handover'), sub('leaver'))).id).not.toBe(user.id);
        expect((await login(mail('successor'), sub('new-owner'))).id).toBe(user.id);
    });

    it('④ 계정을 지우면 신원도 지워지고, 그 신원은 다시 처음 온 신원이 된다', async () => {
        const user = await login(mail('leaving'), sub('leaving'));
        expect(await getUserManager().deleteUser(user.id)).toBe(true);
        expect(await identities(user.id)).toEqual([]);
        expect((await login(mail('leaving'), sub('leaving'))).id).not.toBe(user.id);
    });

    it('⑤ 처음 온 신원의 콜백 두 개가 동시에 와도 둘 다 들어오고 신원은 하나다', async () => {
        const id = await makeVerified(mail('twice'));
        const [a, b] = await Promise.all([login(mail('twice'), sub('twice')), login(mail('twice'), sub('twice'))]);
        expect([a.id, b.id]).toEqual([id, id]);
        expect(await identities(id)).toHaveLength(1);
    });

    it('⑤ 다른 두 신원이 같은 계정에 동시에 붙으려 하면 하나만 붙는다', async () => {
        const id = await makeVerified(mail('contend'));
        const results = await Promise.allSettled(['x', 'y'].map((s) => getAuthService().findOrCreateOAuthUser(mail('contend'), 'google', sub(s), SIGNUP)));
        expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(await identities(id)).toHaveLength(1);
    });

    it('⑤ 계정을 찾은 뒤 이메일이 바뀌었으면 적지 않고 거절한다 — 이메일 변경이 끝나기를 기다린다', async () => {
        const id = await makeVerified(mail('raced'));
        const client = await mockPool.connect();
        try {
            await client.query('BEGIN');
            await client.query('UPDATE users SET email = $1, username = $1 WHERE id = $2', [mail('raced-new'), id]);
            const linking = linkOAuthIdentity('google', sub('raced'), { userId: id, email: mail('raced') });
            const early = await Promise.race([linking.then(() => 'done', () => 'done'), new Promise((r) => setTimeout(() => r('waiting'), 200))]);
            expect(early).toBe('waiting');
            await client.query('COMMIT');
            await expect(linking).rejects.toBeInstanceOf(OAuthIdentityConflictError);
        } finally {
            client.release();
        }
        expect(await identities(id)).toEqual([]);
    });

    it('이메일이 username 에만 있는 옛 계정에도 붙는다', async () => {
        const id = await makeVerified(mail('legacy'));
        await mockPool.query('UPDATE users SET email = NULL WHERE id = $1', [id]);
        expect((await login(mail('legacy'), sub('legacy'))).id).toBe(id);
        expect(await identities(id)).toHaveLength(1);
    });
});
