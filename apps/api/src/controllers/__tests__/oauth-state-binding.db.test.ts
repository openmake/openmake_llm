/**
 * OAuth state 의 브라우저 묶음(보안 점검 A1-2) — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 * 인메모리 폴백이 아니라 oauth_states 행에 해시가 저장되고 그 행으로 대조되는지 본다.
 */
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { fakeBrowser } from '../../__tests__/contracts/oauth-browser';

const CONN = process.env.TEST_DATABASE_URL;

let mockPool: Pool;
jest.mock('../../data/models/unified-database', () => ({
    ...jest.requireActual('../../data/models/unified-database'),
    getPool: () => mockPool,
}));

import { generateSecureState, stopOAuthCleanup, validateAndConsumeState } from '../auth-oauth-helpers';

const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('oauth_states 의 브라우저 묶음 (실제 Postgres)', () => {
    const REFUSED = { valid: false, client: null };
    const nonceHashOf = async (state: string) =>
        (await mockPool.query('SELECT nonce_hash FROM oauth_states WHERE state = $1', [state])).rows.map((r) => r.nonce_hash);

    beforeAll(() => { mockPool = new Pool({ connectionString: CONN, max: 2 }); });
    afterAll(async () => { stopOAuthCleanup(); await mockPool.end(); });

    test('행에는 쿠키 값이 아니라 해시만 남고, 시작한 브라우저만 통과한다', async () => {
        const browser = fakeBrowser();
        const state = await generateSecureState(browser.res, 'google', 'ios');
        const [hash] = await nonceHashOf(state);
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(browser.cookieHeader().join()).not.toContain(hash);
        expect(await validateAndConsumeState(browser.req(), browser.res, state, 'google')).toEqual({ valid: true, client: 'ios' });
        expect(await nonceHashOf(state)).toEqual([]);
        expect(browser.cookieHeader()).toEqual([]);
    });

    test('다른 브라우저면 거절하고 행도 소비한다', async () => {
        const [attacker, victim] = [fakeBrowser(), fakeBrowser()];
        const state = await generateSecureState(attacker.res, 'google');
        await generateSecureState(victim.res, 'google');
        expect(await validateAndConsumeState(victim.req(), victim.res, state, 'google')).toEqual(REFUSED);
        expect(await nonceHashOf(state)).toEqual([]);
    });

    test('묶이지 않은 행(238 적용 전에 시작한 흐름)은 거절한다', async () => {
        const browser = fakeBrowser();
        await generateSecureState(browser.res, 'google');
        const legacy = `legacy-${randomUUID()}`;
        await mockPool.query(`INSERT INTO oauth_states (state, provider) VALUES ($1, 'google')`, [legacy]);
        expect(await validateAndConsumeState(browser.req(), browser.res, legacy, 'google')).toEqual(REFUSED);
    });
});
