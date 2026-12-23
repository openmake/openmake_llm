/**
 * hasKnownPassword — 감사 기록만으로 "쓸 수 있는 비밀번호가 있는 계정"을 가려내는 조건을 실제 DB 로 본다.
 */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

let pool: Pool;
jest.mock('../../data/models/unified-database', () => ({ getPool: () => pool }));

import { hasKnownPassword } from '../../data/user-password-check';

const connectionString = process.env.TEST_DATABASE_URL;
const describeWithDb = connectionString ? describe : describe.skip;

type Entry = [action: string, details?: object];

describeWithDb('hasKnownPassword', () => {
    const users: string[] = [];

    /** 기록을 적힌 순서대로 1분 간격으로 남긴 사용자 */
    const userWith = async (entries: Entry[]): Promise<string> => {
        const id = randomUUID();
        users.push(id);
        await pool.query("INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')", [id]);
        for (const [i, [action, details]] of entries.entries()) {
            await pool.query(
                "INSERT INTO audit_logs (action, user_id, resource_id, details, timestamp) VALUES ($1, $2, $2, $3, NOW() - INTERVAL '1 hour' + $4 * INTERVAL '1 minute')",
                [action, id, details ? JSON.stringify(details) : null, i],
            );
        }
        return id;
    };

    beforeAll(() => { pool = new Pool({ connectionString }); });
    afterAll(async () => {
        if (!pool) return;
        await pool.query('DELETE FROM audit_logs WHERE user_id = ANY($1)', [users]);
        await pool.query('DELETE FROM users WHERE id = ANY($1)', [users]);
        await pool.end();
    });

    const revoked: Entry = ['user.unverified_credentials_revoked', { provider: 'google' }];
    const cases: Array<[string, Entry[], boolean]> = [
        ['셀프 가입', [['user.register']], true],
        ['비밀번호 변경', [['password.changed']], true],
        ['첫 실행 셋업 관리자', [['setup.completed']], true],
        ['비밀번호 로그인', [['login.succeeded', { method: 'password' }]], true],
        ['비밀번호로 키를 본 적 있음', [['api_key.reveal', { method: 'password' }]], true],
        ['가입 뒤 OAuth 로 로그인', [['user.register'], ['login.succeeded', { method: 'oauth' }]], true],
        ['기록 없음', [], false],
        ['OAuth 로만 로그인', [['login.succeeded', { method: 'oauth' }], ['login.succeeded', { method: 'exchange' }], ['api_key.reveal', { method: 'recent_oauth_login' }]], false],
        ['가입했지만 비밀번호가 폐기됨', [['user.register'], ['login.succeeded', { method: 'password' }], revoked], false],
        ['폐기 뒤 비밀번호를 다시 정함', [['user.register'], revoked, ['password.changed']], true],
    ];
    test.each(cases)('%s', async (_name, entries, expected) => {
        expect(await hasKnownPassword(await userWith(entries))).toBe(expected);
    });

    test('관리자가 초기화하면 관리자가 아니라 비밀번호가 바뀐 계정의 증거다', async () => {
        const [admin, target] = [await userWith([]), await userWith([])];
        await pool.query("INSERT INTO audit_logs (action, user_id, resource_type, resource_id) VALUES ('password.changed', $1, 'user', $2)", [admin, target]);
        expect(await hasKnownPassword(target)).toBe(true);
        expect(await hasKnownPassword(admin)).toBe(false);
    });

    test('남의 기록은 세지 않는다', async () => {
        await userWith([['user.register']]);
        expect(await hasKnownPassword(await userWith([]))).toBe(false);
    });
});
