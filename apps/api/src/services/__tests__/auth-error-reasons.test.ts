/** 로그인 · 가입 · 비밀번호의 실패 — 글은 그대로이고 까닭의 코드와 값이 함께 간다 */
const users = {
    authenticate: jest.fn(), authenticateDetailed: jest.fn(), createUser: jest.fn(), deleteUser: jest.fn(),
    getUserByEmail: jest.fn(), getUserById: jest.fn(), changePassword: jest.fn(),
};
jest.mock('../../data/user-manager', () => ({ getUserManager: () => users, USER_ROLES: { ADMIN: 'admin', USER: 'user', GUEST: 'guest' } }));
jest.mock('../../auth', () => ({ generateToken: jest.fn(() => 'jwt'), clearSessionsForUser: jest.fn() }));
jest.mock('../../config/env', () => ({ getConfig: () => ({ adminEmails: '' }) }));

import { AuthService, validatePasswordComplexity } from '../AuthService';

const EMAIL = 'name@example.com';
const GOOD = 'Secure@123';
const service = () => new AuthService();
const failure = async (run: Promise<{ success: boolean; error?: string; errorDetails?: unknown }>) => {
    const { success, error, errorDetails } = await run;
    return { success, error, errorDetails };
};
const refused = (error: string, errorDetails: Record<string, unknown>) => ({ success: false, error, errorDetails });

beforeEach(() => {
    for (const mock of Object.values(users)) mock.mockReset().mockResolvedValue(null);
    users.createUser.mockResolvedValue({ id: 'u1', email: EMAIL, role: 'user' });
});

describe('가입', () => {
    it('이메일이나 비밀번호가 없다', async () => {
        expect(await failure(service().register({ email: '', password: GOOD }))).toEqual(refused('이메일과 비밀번호를 입력하세요', { reason: 'EMAIL_PASSWORD_REQUIRED' }));
    });

    it('비밀번호 규칙 — 어긴 규칙만, 최소 길이와 함께', async () => {
        expect(await failure(service().register({ email: EMAIL, password: 'abc' }))).toEqual(refused(
            '비밀번호는 8자 이상이어야 합니다, 대문자를 1개 이상 포함해야 합니다, 숫자를 1개 이상 포함해야 합니다, 특수문자를 1개 이상 포함해야 합니다',
            { reason: 'PASSWORD_POLICY', rules: ['length', 'uppercase', 'digit', 'special'], minLength: 8 },
        ));
        expect(validatePasswordComplexity('ABCDEFG1!').details.rules).toEqual(['lowercase']);
        expect(validatePasswordComplexity(GOOD)).toMatchObject({ valid: true, details: { rules: [] } });
    });

    it('이메일 형식', async () => {
        expect(await failure(service().register({ email: 'name', password: GOOD }))).toEqual(refused('유효한 이메일 주소를 입력하세요', { reason: 'EMAIL_INVALID' }));
    });

    it('이미 등록된 이메일', async () => {
        users.createUser.mockResolvedValue(null);
        expect(await failure(service().register({ email: EMAIL, password: GOOD }))).toEqual(refused('이미 등록된 이메일입니다', { reason: 'EMAIL_ALREADY_REGISTERED' }));
    });

    it('법정대리인 이메일 — 나이 기준은 언어의 것을 싣는다', async () => {
        const birthDate = `${new Date().getUTCFullYear() - 5}-01-01`;
        expect(await failure(service().register({ email: EMAIL, password: GOOD, birthDate, consentLocale: 'ko' }))).toEqual(refused(
            '14세 미만 가입 시 법정대리인 이메일이 필요합니다', { reason: 'GUARDIAN_EMAIL_REQUIRED', minAge: 14 },
        ));
    });
});

describe('로그인', () => {
    it('입력이 없다', async () => {
        expect(await failure(service().login({ email: EMAIL, password: '' }))).toEqual(refused('이메일과 비밀번호를 입력하세요', { reason: 'EMAIL_PASSWORD_REQUIRED' }));
    });

    it('틀린 비밀번호와 잠긴 계정은 글도 코드도 같다 — 계정이 있는지, 잠겼는지 드러내지 않는다', async () => {
        const expected = refused('이메일 또는 비밀번호가 올바르지 않습니다', { reason: 'INVALID_CREDENTIALS' });
        users.authenticateDetailed.mockResolvedValueOnce({ user: null, locked: false });
        expect(await failure(service().login({ email: EMAIL, password: 'x' }))).toEqual(expected);
        users.authenticateDetailed.mockResolvedValueOnce({ user: null, locked: true });
        expect(await failure(service().login({ email: EMAIL, password: 'x' }))).toEqual(expected);
        // 확인과 발급 사이에 계정이 사라진 때
        users.authenticateDetailed.mockResolvedValueOnce({ user: { id: 'u1', email: EMAIL, role: 'user' }, locked: false });
        expect(await failure(service().login({ email: EMAIL, password: 'x' }))).toEqual(expected);
    });
});

describe('비밀번호 변경', () => {
    const change = (over: Record<string, unknown> = {}) => failure(service().changePassword({ userId: 'u1', currentEmail: EMAIL, currentPassword: GOOD, newPassword: 'NewSecure@456', ...over }));

    it('빈 값 · 규칙 · 현재 비밀번호', async () => {
        expect(await change({ currentPassword: '' })).toEqual(refused('현재 비밀번호와 새 비밀번호를 입력하세요', { reason: 'PASSWORDS_REQUIRED' }));
        expect(await change({ newPassword: 'NewSecure456' })).toEqual(refused('특수문자를 1개 이상 포함해야 합니다', { reason: 'PASSWORD_POLICY', rules: ['special'], minLength: 8 }));
        expect(await change()).toEqual(refused('현재 비밀번호가 올바르지 않습니다', { reason: 'CURRENT_PASSWORD_INCORRECT' }));
    });

    it('확인한 뒤 비밀번호가 폐기된 때도 같은 코드', async () => {
        users.authenticate.mockResolvedValue({ id: 'u1' });
        expect(await change()).toEqual(refused('현재 비밀번호가 올바르지 않습니다', { reason: 'CURRENT_PASSWORD_INCORRECT' }));
    });
});
