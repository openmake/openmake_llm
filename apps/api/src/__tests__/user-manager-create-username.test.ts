/**
 * UserManager.createUser 의 이름(username) — 2026-12-16
 *
 * 관리자 "사용자 추가"가 이름을 실제로 보내게 되면서(종전엔 `name` 으로 보내 버려졌다) username(UNIQUE)
 * 유일성 위반이 날 수 있다. 이미 있는 이름은 500 이 아니라 409 AppError(USERNAME_TAKEN)로,
 * 이름 자리에 이메일이 들어간 경우의 위반은 종전처럼 이메일 중복(null)으로 다룬다.
 */

jest.mock('../data/models/unified-database', () => ({
    getPool: jest.fn(),
}));
jest.mock('../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
// bcrypt 12 라운드는 느리다 — 해시 값은 이 시험과 무관하다.
jest.mock('bcryptjs', () => ({ ...jest.requireActual('bcryptjs'), hash: jest.fn(async () => 'hashed-placeholder') }));

import { getUserManager } from '../data/user-manager';
import { USERNAME_TAKEN_ERROR_CODE, USERNAME_TAKEN_ERROR_MESSAGE } from '../data/user-manager-username-conflict';
import { getPool } from '../data/models/unified-database';
import { AppError } from '../utils/error-handler';

const EMAIL = 'name@example.com';
const uniqueViolation = () => Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });

describe('UserManager.createUser — 이름(username) 유일성', () => {
    let insertError: Error | undefined;
    let inserts: unknown[][];

    beforeEach(() => {
        insertError = undefined;
        inserts = [];
        const query = jest.fn(async (sql: string, params?: unknown[]) => {
            if (sql.startsWith("SELECT nextval('users_id_seq')")) return { rows: [{ id: '7' }] };
            if (sql.trimStart().startsWith('INSERT INTO users')) {
                inserts.push(params ?? []);
                if (insertError) throw insertError;
                return { rowCount: 1, rows: [] };
            }
            if (sql.startsWith('SELECT * FROM users WHERE id')) {
                const p = inserts[0];
                return { rows: [{ id: p[0], username: p[1], password_hash: p[2], email: p[3], role: p[4], is_active: true, created_at: p[5], updated_at: p[6], last_login: null }] };
            }
            return { rows: [] }; // 이메일 중복 확인 — 없음
        });
        (getPool as jest.Mock).mockReturnValue({ query });
    });

    test('준 이름이 username 자리에 들어가고 응답에도 username 으로 실린다', async () => {
        const user = await getUserManager().createUser({ username: '홍길동', email: EMAIL, password: 'x' });
        expect(inserts[0][1]).toBe('홍길동');
        expect(inserts[0][3]).toBe(EMAIL);
        expect(user).toMatchObject({ username: '홍길동', email: EMAIL });
    });

    test('준 이름이 이미 있으면(유일성 위반) 409 AppError USERNAME_TAKEN — 500 이나 이메일 문구가 아니다', async () => {
        insertError = uniqueViolation();
        const err = await getUserManager().createUser({ username: '홍길동', email: EMAIL, password: 'x' }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(AppError);
        expect(err).toMatchObject({ statusCode: 409, code: USERNAME_TAKEN_ERROR_CODE, message: USERNAME_TAKEN_ERROR_MESSAGE });
    });

    test('이름을 주지 않아 이메일이 이름 자리에 들어간 경우의 위반은 종전처럼 이메일 중복(null)', async () => {
        insertError = uniqueViolation();
        await expect(getUserManager().createUser({ email: EMAIL, password: 'x' })).resolves.toBeNull();
        expect(inserts[0][1]).toBe(EMAIL);
    });

    test('유일성 위반이 아닌 오류는 그대로 던진다', async () => {
        insertError = new Error('db down');
        await expect(getUserManager().createUser({ username: '홍길동', email: EMAIL, password: 'x' })).rejects.toThrow('db down');
    });
});
