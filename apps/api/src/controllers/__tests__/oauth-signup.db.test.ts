/**
 * 소셜 첫 가입 — 나이와 약관 동의를 받은 뒤에만 계정이 된다. 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 *  ① 처음 온 신원은 가입 정보가 없으면 계정도 신원 기록도 남기지 않는다
 *  ② 가입 정보가 있으면 계정·생년월일·동의 2건·신원이 함께 남고, 다음 로그인은 묻지 않는다
 *  ③ 기준 나이보다 어리면 만들지 않는다
 *  ④ 동의를 적지 못하면 계정도 남지 않는다
 *  ⑤ 이미 있는 계정은 묻지 않는다
 *  ⑥ 이메일 주인이 확인되지 않은 계정은 새로 묻고, 앞사람의 생년월일과 동의를 이어받지 않는다
 *  ⑦ 그 계정의 생년월일·동의·확인됨은 함께 남거나 함께 남지 않는다
 */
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

import { CURRENT_POLICY_VERSION } from '../../config/policy';
import { getUserManager } from '../../data/user-manager';
import { getAuthService, type OAuthSignup } from '../../services/AuthService';

const describeOrSkip = CONN ? describe : describe.skip;
const ADULT: OAuthSignup = { birthDate: '1990-01-01', consentLocale: 'de', consentIp: '203.0.113.7', consentUserAgent: 'jest' };

describeOrSkip('소셜 첫 가입 (실제 Postgres)', () => {
    const mail = (name: string) => `${name}-${TAG}@example.com`;
    const sub = (name: string) => `${name}-${TAG}`;
    const enter = (name: string, signup?: OAuthSignup) => getAuthService().findOrCreateOAuthUser(mail(name), 'google', sub(name), signup);
    const accountsAt = async (name: string) => (await mockPool.query(
        'SELECT id, birth_date::text AS birth_date FROM users WHERE email = $1', [mail(name)])).rows;
    const identitiesOf = async (name: string) => (await mockPool.query(
        'SELECT user_id FROM user_oauth_identities WHERE subject = $1', [sub(name)])).rows;
    const consentsOf = async (userId: string) => (await mockPool.query(
        'SELECT consent_type, consent_version, consent_locale, granted, ip_address, user_agent FROM consent_logs WHERE user_id = $1 ORDER BY consent_type', [userId])).rows;

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 4 });
        await getUserManager().ensureReady().catch(() => undefined);
    });
    afterAll(async () => {
        await mockPool.query('DELETE FROM users WHERE username LIKE $1', [`%-${TAG}@example.com`]);
        await mockPool.end();
    });

    it('① 가입 정보가 없으면 아무것도 남기지 않고 가입이 필요하다고 알린다', async () => {
        const r = await enter('ask');
        expect(r).toMatchObject({ success: false, needsSignup: true });
        expect(r.token).toBeUndefined();
        expect(await accountsAt('ask')).toEqual([]);
        expect(await identitiesOf('ask')).toEqual([]);
    });

    it('② 가입 정보가 있으면 계정·생년월일·동의·신원이 남고, 다음부터는 묻지 않는다', async () => {
        const r = await enter('join', ADULT);
        expect(r).toMatchObject({ success: true, token: expect.any(String) });
        expect(await accountsAt('join')).toEqual([{ id: r.user!.id, birth_date: '1990-01-01' }]);
        expect(await identitiesOf('join')).toEqual([{ user_id: r.user!.id }]);
        const consent = { consent_version: CURRENT_POLICY_VERSION, consent_locale: 'de', granted: true, ip_address: '203.0.113.7', user_agent: 'jest' };
        expect(await consentsOf(r.user!.id)).toEqual([{ consent_type: 'privacy_policy', ...consent }, { consent_type: 'terms_of_service', ...consent }]);

        expect(await enter('join')).toMatchObject({ success: true, user: { id: r.user!.id } });
        expect(await consentsOf(r.user!.id)).toHaveLength(2);
    });

    it('③ 만 14세보다 어리면 화면 언어와 상관없이 만들지 않고, 14세가 되는 날부터 만든다', async () => {
        const birthday = (offsetDays: number) => {
            const d = new Date();
            d.setUTCFullYear(d.getUTCFullYear() - 14);
            d.setUTCDate(d.getUTCDate() + offsetDays);
            return d.toISOString().slice(0, 10);
        };
        for (const consentLocale of ['ko', 'ja', 'de']) {
            expect(await enter('young', { ...ADULT, consentLocale, birthDate: birthday(1) }))
                .toMatchObject({ success: false, errorDetails: { reason: 'MINIMUM_AGE_REQUIRED', minAge: 14 } });
        }
        expect(await accountsAt('young')).toEqual([]);
        expect(await enter('young', { ...ADULT, birthDate: birthday(0) })).toMatchObject({ success: true });
    });

    it('④ 동의를 적지 못하면 계정도 남지 않는다', async () => {
        await expect(enter('broken', { ...ADULT, consentLocale: null as unknown as string })).rejects.toThrow();
        expect(await accountsAt('broken')).toEqual([]);
        expect(await identitiesOf('broken')).toEqual([]);
    });

    it('⑤ 이미 있는 계정은 새 신원으로 와도 묻지 않는다', async () => {
        const user = (await getUserManager().createUser({ email: mail('known'), password: 'Secure@123', emailVerified: true }))!;
        expect(await enter('known')).toMatchObject({ success: true, user: { id: user.id } });
    });

    it('⑥ 확인되지 않은 계정은 묻기 전에는 그대로 두고, 가입 정보를 받으면 그 값으로 바꾼다', async () => {
        const user = (await getUserManager().createUser({ email: mail('squat'), password: 'Secure@123' }))!;
        await mockPool.query("UPDATE users SET birth_date = '1970-01-01' WHERE id = $1", [user.id]);
        expect(await enter('squat')).toMatchObject({ success: false, needsSignup: true });
        expect(await getUserManager().authenticate(mail('squat'), 'Secure@123')).not.toBeNull();
        expect(await identitiesOf('squat')).toEqual([]);

        expect(await enter('squat', { ...ADULT, birthDate: '2020-01-01' })).toMatchObject({ success: false, errorDetails: { reason: 'MINIMUM_AGE_REQUIRED' } });
        expect(await enter('squat', ADULT)).toMatchObject({ success: true, user: { id: user.id } });
        expect(await accountsAt('squat')).toEqual([{ id: user.id, birth_date: '1990-01-01' }]);
        expect(await consentsOf(user.id)).toHaveLength(2);
        expect(await getUserManager().authenticate(mail('squat'), 'Secure@123')).toBeNull();
        expect(await enter('squat')).toMatchObject({ success: true });
    });

    it('⑦ 확인되지 않은 계정의 동의를 적지 못하면 확인됨도 생년월일도 남기지 않고, 다음에 다시 묻는다', async () => {
        const user = (await getUserManager().createUser({ email: mail('half'), password: 'Secure@123' }))!;
        await mockPool.query("UPDATE users SET birth_date = '1970-01-01' WHERE id = $1", [user.id]);
        await expect(enter('half', { ...ADULT, consentLocale: null as unknown as string })).rejects.toThrow();
        expect(await accountsAt('half')).toEqual([{ id: user.id, birth_date: '1970-01-01' }]);
        expect(await consentsOf(user.id)).toEqual([]);
        expect(await enter('half')).toMatchObject({ needsSignup: true });
    });
});
