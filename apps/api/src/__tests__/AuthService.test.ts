/**
 * AuthService 단위 테스트
 *
 * 테스트 범위:
 * - register: 유효성 검사, 이메일 형식, 비밀번호 복잡도, 중복 이메일, 성공
 * - login: 빈 필드 검증, 인증 실패, 성공 (토큰 반환)
 * - changePassword: 빈 필드, 새 비밀번호 복잡도, 현재 비밀번호 틀림, 성공
 * - findOrCreateOAuthUser: 신규 생성, 기존 조회, 어드민 승격, 생성 실패
 * - getAvailableProviders: 설정 기반 프로바이더 목록
 * - getAuthService: 싱글톤 반환
 */

// ─────────────────────────────────────────────
// Mock 설정
// ─────────────────────────────────────────────

const mockCreateUser = jest.fn();
const mockAuthenticate = jest.fn();
const mockGetUserByEmail = jest.fn();
const mockGetUserById = jest.fn();
const mockChangePassword = jest.fn();
const mockChangeRole = jest.fn();
const mockUpdateLastLogin = jest.fn();
const mockResetUnverifiedAccount = jest.fn();
const mockLogAudit = jest.fn();
const mockFindIdentity = jest.fn();
const mockLinkIdentity = jest.fn();

jest.mock('../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../data/retry-wrapper', () => ({ withTransaction: (_pool: unknown, run: (client: unknown) => unknown) => run({ query: async () => ({ rows: [] }) }) }));

jest.mock('../data/oauth-identities', () => ({
    findOAuthIdentityUserId: (...args: unknown[]) => mockFindIdentity(...args),
    linkOAuthIdentity: (...args: unknown[]) => mockLinkIdentity(...args),
}));

jest.mock('../services/AuditService', () => ({
    getAuditService: () => ({ logAudit: (...args: unknown[]) => mockLogAudit(...args) }),
}));

jest.mock('../data/user-manager', () => ({
    getUserManager: jest.fn().mockReturnValue({
        createUser: jest.fn(),
        authenticate: jest.fn(),
        getUserByEmail: jest.fn(),
        getUserById: jest.fn(),
        changePassword: jest.fn(),
        changeRole: jest.fn(),
        updateLastLogin: jest.fn(),
    }),
    // AuthService.ts 가 직접 import 하는 USER_ROLES — mock 에 누락되면 undefined 참조 에러
    USER_ROLES: {
        ADMIN: 'admin',
        USER: 'user',
        GUEST: 'guest',
    },
}));

jest.mock('../auth', () => ({
    generateToken: jest.fn().mockReturnValue('jwt-token-abc'),
    clearSessionsForUser: jest.fn(),
}));

jest.mock('../config/env', () => ({
    getConfig: jest.fn().mockReturnValue({
        adminEmails: 'admin@example.com',
        googleClientId: '',
        googleClientSecret: '',
        githubClientId: '',
        githubClientSecret: '',
    }),
}));

jest.mock('../utils/logger', () => ({
    createLogger: jest.fn().mockReturnValue({
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
    }),
}));

// ─────────────────────────────────────────────
// Import after mocks
// ─────────────────────────────────────────────

import { AuthService, getAuthService } from '../services/AuthService';
import { getUserManager } from '../data/user-manager';
import { generateToken, clearSessionsForUser } from '../auth';
import { getConfig } from '../config/env';
import { createLogger } from '../utils/logger';
import type { PublicUser } from '../data/user-manager';

/** 소셜 첫 가입 확인 화면에서 받은 것 */
const SIGNUP = { birthDate: '1990-01-01', consentLocale: 'ko' };

// ─────────────────────────────────────────────
// 헬퍼
// ─────────────────────────────────────────────

function makePublicUser(overrides: Partial<PublicUser> = {}): PublicUser {
    return {
        id: 'user-001',
        email: 'user@example.com',
        role: 'user',
        is_active: true,
        created_at: '2026-01-01T00:00:00.000Z',
        ...overrides,
    } as PublicUser;
}

const VALID_PASSWORD = 'Secure@123';

// ─────────────────────────────────────────────
// beforeEach
// ─────────────────────────────────────────────

beforeEach(() => {
    jest.clearAllMocks();

    (getUserManager as jest.Mock).mockReturnValue({
        createUser: mockCreateUser,
        authenticate: mockAuthenticate,
        // login 은 authenticateDetailed(W3 S7) — 같은 mockAuthenticate 결과를 잠금 없음으로 감싼다.
        authenticateDetailed: async (email: string, password: string) => ({ user: await mockAuthenticate(email, password), locked: false }),
        getUserByEmail: mockGetUserByEmail,
        getUserById: mockGetUserById,
        changePassword: mockChangePassword,
        changeRole: mockChangeRole,
        updateLastLogin: mockUpdateLastLogin,
        resetUnverifiedAccount: mockResetUnverifiedAccount,
    });
    mockResetUnverifiedAccount.mockReset().mockResolvedValue({ revokedApiKeys: 0 });
    mockLogAudit.mockReset().mockResolvedValue(undefined);
    mockFindIdentity.mockReset().mockResolvedValue(null);
    mockLinkIdentity.mockReset().mockResolvedValue(undefined);
    (generateToken as jest.Mock).mockReset();

    (generateToken as jest.Mock).mockReturnValue('jwt-token-abc');

    (getConfig as jest.Mock).mockReturnValue({
        adminEmails: 'admin@example.com',
        googleClientId: '',
        googleClientSecret: '',
        githubClientId: '',
        githubClientSecret: '',
    });

    mockCreateUser.mockResolvedValue(null);
    mockAuthenticate.mockResolvedValue(null);
    mockGetUserByEmail.mockResolvedValue(null);
    mockGetUserById.mockResolvedValue(null);
    mockChangePassword.mockResolvedValue(null);
    mockChangeRole.mockResolvedValue(null);
    mockUpdateLastLogin.mockResolvedValue(undefined);
});

// ─────────────────────────────────────────────
// 테스트
// ─────────────────────────────────────────────

describe('AuthService', () => {
    let service: AuthService;

    beforeEach(() => {
        service = new AuthService();
    });

    // ─────────────────────────────────────────
    // register
    // ─────────────────────────────────────────
    describe('register', () => {
        test('이메일이 없으면 실패를 반환한다', async () => {
            const result = await service.register({ email: '', password: VALID_PASSWORD });
            expect(result.success).toBe(false);
            expect(result.error).toContain('이메일과 비밀번호를 입력하세요');
        });

        test('비밀번호가 없으면 실패를 반환한다', async () => {
            const result = await service.register({ email: 'user@example.com', password: '' });
            expect(result.success).toBe(false);
        });

        test('비밀번호가 8자 미만이면 실패를 반환한다', async () => {
            const result = await service.register({ email: 'user@example.com', password: 'Ab1@' });
            expect(result.success).toBe(false);
            expect(result.error).toContain('8자 이상');
        });

        test('대문자가 없으면 실패를 반환한다', async () => {
            const result = await service.register({ email: 'user@example.com', password: 'secure@123' });
            expect(result.success).toBe(false);
            expect(result.error).toContain('대문자');
        });

        test('소문자가 없으면 실패를 반환한다', async () => {
            const result = await service.register({ email: 'user@example.com', password: 'SECURE@123' });
            expect(result.success).toBe(false);
            expect(result.error).toContain('소문자');
        });

        test('숫자가 없으면 실패를 반환한다', async () => {
            const result = await service.register({ email: 'user@example.com', password: 'Secure@abc' });
            expect(result.success).toBe(false);
            expect(result.error).toContain('숫자');
        });

        test('특수문자가 없으면 실패를 반환한다', async () => {
            const result = await service.register({ email: 'user@example.com', password: 'Secure1234' });
            expect(result.success).toBe(false);
            expect(result.error).toContain('특수문자');
        });

        test('이메일 형식이 올바르지 않으면 실패를 반환한다', async () => {
            const result = await service.register({ email: 'not-an-email', password: VALID_PASSWORD });
            expect(result.success).toBe(false);
            expect(result.error).toContain('유효한 이메일');
        });

        test('이미 등록된 이메일이면 실패를 반환한다', async () => {
            mockCreateUser.mockResolvedValue(null);
            const result = await service.register({ email: 'user@example.com', password: VALID_PASSWORD });
            expect(result.success).toBe(false);
            expect(result.error).toContain('이미 등록된 이메일');
        });

        test('성공 시 success=true와 user를 반환한다', async () => {
            mockCreateUser.mockResolvedValue(makePublicUser());
            const result = await service.register({ email: 'user@example.com', password: VALID_PASSWORD });
            expect(result.success).toBe(true);
            expect(result.user).toBeDefined();
        });

        test('성공 시 token이 포함되지 않는다', async () => {
            mockCreateUser.mockResolvedValue(makePublicUser());
            const result = await service.register({ email: 'user@example.com', password: VALID_PASSWORD });
            expect(result.token).toBeUndefined();
        });

        // 보안 점검 A1 — 셀프 가입은 이메일 소유 확인이 없으므로 ADMIN_EMAILS 에 든 주소라도 관리자가 되지 않는다.
        test('ADMIN_EMAILS 에 든 이메일로 셀프 가입해도(role:admin 전달 포함) role=user 로 만든다', async () => {
            mockCreateUser.mockResolvedValue(makePublicUser({ email: 'admin@example.com' }));
            await service.register({ email: 'admin@example.com', password: VALID_PASSWORD, role: 'admin' });
            expect(mockCreateUser).toHaveBeenCalledWith(
                expect.objectContaining({ role: 'user' })
            );
            expect(mockCreateUser).not.toHaveBeenCalledWith(
                expect.objectContaining({ role: 'admin' })
            );
        });

        test('ADMIN_EMAILS 대소문자가 달라도 셀프 가입은 role=user 이고 승격 경로 안내를 info 로 남긴다', async () => {
            mockCreateUser.mockResolvedValue(makePublicUser({ email: 'Admin@Example.com' }));
            await service.register({ email: 'Admin@Example.com', password: VALID_PASSWORD });
            expect(mockCreateUser).toHaveBeenCalledWith(expect.objectContaining({ role: 'user' }));
            const log = (createLogger as jest.Mock)();
            expect(log.info).toHaveBeenCalledWith('관리자 승격은 OAuth 검증 이메일 또는 관리자 화면에서만');
        });

        test('일반 이메일 셀프 가입은 승격 안내 로그 없이 role=user', async () => {
            mockCreateUser.mockResolvedValue(makePublicUser());
            await service.register({ email: 'user@example.com', password: VALID_PASSWORD });
            expect(mockCreateUser).toHaveBeenCalledWith(expect.objectContaining({ role: 'user' }));
            const log = (createLogger as jest.Mock)();
            expect(log.info).not.toHaveBeenCalledWith('관리자 승격은 OAuth 검증 이메일 또는 관리자 화면에서만');
        });
    });

    // ─────────────────────────────────────────
    // login
    // ─────────────────────────────────────────
    describe('login', () => {
        test('이메일이 없으면 실패를 반환한다', async () => {
            const result = await service.login({ email: '', password: VALID_PASSWORD });
            expect(result.success).toBe(false);
        });

        test('비밀번호가 없으면 실패를 반환한다', async () => {
            const result = await service.login({ email: 'user@example.com', password: '' });
            expect(result.success).toBe(false);
        });

        test('인증 실패 시 실패를 반환한다', async () => {
            mockAuthenticate.mockResolvedValue(null);
            const result = await service.login({ email: 'user@example.com', password: 'wrongpass' });
            expect(result.success).toBe(false);
            expect(result.error).toContain('이메일 또는 비밀번호');
        });

        test('성공 시 success=true, token, user를 반환한다', async () => {
            mockAuthenticate.mockResolvedValue(makePublicUser());
            mockGetUserById.mockResolvedValue(makePublicUser());
            const result = await service.login({ email: 'user@example.com', password: VALID_PASSWORD });
            expect(result.success).toBe(true);
            expect(result.token).toBe('jwt-token-abc');
            expect(result.user).toBeDefined();
        });

        test('성공 시 generateToken이 user와 함께 호출된다', async () => {
            const user = makePublicUser();
            mockAuthenticate.mockResolvedValue(user);
            mockGetUserById.mockResolvedValue(user);
            const result = await service.login({ email: 'user@example.com', password: VALID_PASSWORD });
            expect(generateToken).toHaveBeenCalledWith(user, result.issuedAtSec);
        });

        test.each([
            ['무효화 시각이 바뀌었으면', { tokens_valid_after: new Date().toISOString() }],
            ['비활성으로 바뀌었으면', { is_active: false }],
        ])('비밀번호를 맞춘 뒤 다시 읽은 계정의 %s 같은 문구로 거절한다(보안 점검 G-3)', async (_name, changed) => {
            mockAuthenticate.mockResolvedValue(makePublicUser());
            mockGetUserById.mockResolvedValue({ ...makePublicUser(), ...changed });
            const result = await service.login({ email: 'user@example.com', password: VALID_PASSWORD });
            expect(result).toEqual({ success: false, error: '이메일 또는 비밀번호가 올바르지 않습니다', errorDetails: { reason: 'INVALID_CREDENTIALS' } });
            expect(generateToken).not.toHaveBeenCalled();
        });
    });

    // ─────────────────────────────────────────
    // changePassword
    // ─────────────────────────────────────────
    describe('changePassword', () => {
        const baseData = {
            userId: 'user-001',
            currentEmail: 'user@example.com',
            currentPassword: VALID_PASSWORD,
            newPassword: 'NewSecure@456',
        };

        const CUT_AT = Date.UTC(2026, 0, 1);

        test('현재 비밀번호가 없으면 실패를 반환한다', async () => {
            const result = await service.changePassword({ ...baseData, currentPassword: '' });
            expect(result.success).toBe(false);
        });

        test('새 비밀번호가 없으면 실패를 반환한다', async () => {
            const result = await service.changePassword({ ...baseData, newPassword: '' });
            expect(result.success).toBe(false);
        });

        test('새 비밀번호가 복잡도 미충족이면 실패를 반환한다', async () => {
            const result = await service.changePassword({ ...baseData, newPassword: 'simple' });
            expect(result.success).toBe(false);
            expect(result.error).toBeDefined();
        });

        test('현재 비밀번호 인증 실패 시 실패를 반환한다', async () => {
            mockAuthenticate.mockResolvedValue(null);
            const result = await service.changePassword(baseData);
            expect(result.success).toBe(false);
            expect(result.error).toContain('현재 비밀번호가 올바르지 않습니다');
        });

        test('성공 시 success를 반환한다', async () => {
            mockAuthenticate.mockResolvedValue(makePublicUser());
            mockChangePassword.mockResolvedValue(CUT_AT);
            const result = await service.changePassword(baseData);
            expect(result.success).toBe(true);
        });

        // 보안 점검 H-10 — 이전 토큰을 끊은 시각이 다음 초라 그때까지 기다린 뒤 발급할 시각을 정한다
        test('끊은 시각이 지난 뒤의 발급 시각과 계정을 돌려준다', async () => {
            const cutAt = Date.now() + 120;
            mockAuthenticate.mockResolvedValue(makePublicUser());
            mockChangePassword.mockResolvedValue(cutAt);
            mockGetUserById.mockResolvedValue(makePublicUser({ tokens_valid_after: new Date(cutAt).toISOString() }));
            const result = await service.changePassword(baseData);
            expect(Date.now()).toBeGreaterThanOrEqual(cutAt);
            expect(result.user?.id).toBe('user-001');
            expect(result.issuedAtSec).toBeGreaterThanOrEqual(Math.floor(cutAt / 1000));
        });

        test('기다리는 사이 다시 끊겼으면 계정도 발급 시각도 돌려주지 않는다', async () => {
            mockAuthenticate.mockResolvedValue(makePublicUser());
            mockChangePassword.mockResolvedValue(CUT_AT);
            mockGetUserById.mockResolvedValue(makePublicUser({ tokens_valid_after: new Date(CUT_AT + 1).toISOString() }));
            expect(await service.changePassword(baseData)).toEqual({ success: true, reauthMethod: 'password' });
        });

        test('userManager.changePassword에 userId와 새 비밀번호를 전달한다', async () => {
            mockAuthenticate.mockResolvedValue(makePublicUser());
            mockChangePassword.mockResolvedValue(CUT_AT);
            await service.changePassword(baseData);
            expect(mockChangePassword).toHaveBeenCalledWith('user-001', 'NewSecure@456', expect.any(Date));
        });

        // 보안 점검 A2 — 비밀번호를 바꾸면 그 전에 발급된 토큰·세션은 모두 못 쓴다. 토큰 무효화 기준 시각은
        // userManager.changePassword 의 같은 UPDATE 가 쓰고(user-manager-auth-lookup.test), 서비스는 세션 맵을 비운다.
        test('성공 시 세션 맵을 userId 로 1회 비운다', async () => {
            mockAuthenticate.mockResolvedValue(makePublicUser());
            mockChangePassword.mockResolvedValue(CUT_AT);
            await service.changePassword(baseData);
            expect(clearSessionsForUser).toHaveBeenCalledTimes(1);
            expect(clearSessionsForUser).toHaveBeenCalledWith('user-001');
        });

        test('비밀번호가 바뀌지 않았으면(현재 비밀번호 틀림·갱신 0행) 세션을 건드리지 않는다', async () => {
            mockAuthenticate.mockResolvedValue(null);
            await service.changePassword(baseData);
            mockAuthenticate.mockResolvedValue(makePublicUser());
            mockChangePassword.mockResolvedValue(null);
            await service.changePassword(baseData);
            expect(clearSessionsForUser).not.toHaveBeenCalled();
        });
    });

    // ─────────────────────────────────────────
    // findOrCreateOAuthUser
    // ─────────────────────────────────────────
    describe('findOrCreateOAuthUser', () => {
        test('기존 사용자가 있으면 신규 생성하지 않는다', async () => {
            const existingUser = makePublicUser({ email: 'user@example.com', role: 'user' });
            mockGetUserByEmail.mockResolvedValue({ id: 'user-001', email: 'user@example.com', password: 'hash', role: 'user', emailVerified: true });
            mockGetUserById.mockResolvedValue(existingUser);

            const result = await service.findOrCreateOAuthUser('user@example.com', 'google', 'sub-1', SIGNUP);

            expect(result.success).toBe(true);
            expect(mockCreateUser).not.toHaveBeenCalled();
        });

        test('기존 사용자이면 token이 생성된다', async () => {
            mockGetUserByEmail.mockResolvedValue({ id: 'user-001', email: 'user@example.com', password: 'hash', role: 'user', emailVerified: true });
            mockGetUserById.mockResolvedValue(makePublicUser());

            const result = await service.findOrCreateOAuthUser('user@example.com', 'google', 'sub-1', SIGNUP);
            expect(result.token).toBe('jwt-token-abc');
        });

        test('신규 사용자이면 createUser가 호출된다', async () => {
            mockGetUserByEmail.mockResolvedValue(null);
            mockGetUserById.mockResolvedValue(null);
            mockCreateUser.mockResolvedValue(makePublicUser());

            await service.findOrCreateOAuthUser('newuser@example.com', 'github', 'sub-1', SIGNUP);

            expect(mockCreateUser).toHaveBeenCalledTimes(1);
        });

        test('신규 사용자 생성 시 랜덤 비밀번호로 생성된다', async () => {
            mockGetUserByEmail.mockResolvedValue(null);
            mockGetUserById.mockResolvedValue(null);
            mockCreateUser.mockResolvedValue(makePublicUser());

            await service.findOrCreateOAuthUser('newuser@example.com', 'google', 'sub-1', SIGNUP);

            const callArg = mockCreateUser.mock.calls[0][0];
            expect(typeof callArg.password).toBe('string');
            expect(callArg.password.length).toBeGreaterThan(0);
        });

        test('어드민 이메일이면 admin role로 생성된다', async () => {
            mockGetUserByEmail.mockResolvedValue(null);
            mockGetUserById.mockResolvedValue(null);
            mockCreateUser.mockResolvedValue(makePublicUser({ role: 'admin' }));

            await service.findOrCreateOAuthUser('admin@example.com', 'google', 'sub-1', SIGNUP);

            expect(mockCreateUser).toHaveBeenCalledWith(
                expect.objectContaining({ role: 'admin' })
            );
        });

        test('일반 이메일이면 user role로 생성된다', async () => {
            mockGetUserByEmail.mockResolvedValue(null);
            mockGetUserById.mockResolvedValue(null);
            mockCreateUser.mockResolvedValue(makePublicUser({ role: 'user' }));

            await service.findOrCreateOAuthUser('regular@example.com', 'google', 'sub-1', SIGNUP);

            expect(mockCreateUser).toHaveBeenCalledWith(
                expect.objectContaining({ role: 'user' })
            );
        });

        test('createUser 실패 시 실패를 반환한다', async () => {
            mockGetUserByEmail.mockResolvedValue(null);
            mockGetUserById.mockResolvedValue(null);
            mockCreateUser.mockResolvedValue(null);

            const result = await service.findOrCreateOAuthUser('newuser@example.com', 'google', 'sub-1', SIGNUP);

            expect(result.success).toBe(false);
            expect(result.error).toContain('사용자 생성 실패');
        });

        test('기존 사용자가 어드민 이메일이고 user 역할이면 어드민으로 승격된다', async () => {
            const existingUser = makePublicUser({ email: 'admin@example.com', role: 'user' });
            mockGetUserByEmail.mockResolvedValue({ id: 'user-001', email: 'admin@example.com', password: 'hash', role: 'user', emailVerified: true });
            mockGetUserById.mockResolvedValue(existingUser);
            mockChangeRole.mockResolvedValue(makePublicUser({ role: 'admin' }));

            await service.findOrCreateOAuthUser('admin@example.com', 'google', 'sub-1', SIGNUP);

            expect(mockChangeRole).toHaveBeenCalledWith('user-001', 'admin');
        });

        test('기존 사용자가 이미 어드민이면 승격 호출 안 함', async () => {
            const existingUser = makePublicUser({ email: 'admin@example.com', role: 'admin' });
            mockGetUserByEmail.mockResolvedValue({ id: 'user-001', email: 'admin@example.com', password: 'hash', role: 'admin', emailVerified: true });
            mockGetUserById.mockResolvedValue(existingUser);

            await service.findOrCreateOAuthUser('admin@example.com', 'google', 'sub-1', SIGNUP);

            expect(mockChangeRole).not.toHaveBeenCalled();
        });

        // 보안 점검 A1-1 — 셀프 가입은 이메일 소유를 확인하지 않으므로, 미확인 계정의 기존 자격증명은 붙이기 전에 폐기한다.
        test('신규 OAuth 계정은 이메일 확인됨으로 만든다', async () => {
            mockCreateUser.mockResolvedValue(makePublicUser());
            await service.findOrCreateOAuthUser('newuser@example.com', 'google', 'sub-1', SIGNUP);
            expect(mockCreateUser).toHaveBeenCalledWith(expect.objectContaining({ emailVerified: true }));
        });

        test('셀프 가입은 이메일 확인됨으로 표시하지 않는다', async () => {
            mockCreateUser.mockResolvedValue(makePublicUser());
            await service.register({ email: 'user@example.com', password: VALID_PASSWORD });
            expect(mockCreateUser.mock.calls[0][0].emailVerified).toBeUndefined();
        });

        test('미확인 기존 계정이면 자격증명 폐기 → 신원 연결 → 승격 → 토큰 발급 순서이고 감사에 남긴다', async () => {
            const order: string[] = [];
            mockGetUserByEmail.mockResolvedValue({ id: 'user-001', email: 'admin@example.com', password: 'hash', role: 'user', emailVerified: false });
            mockGetUserById.mockResolvedValue(makePublicUser({ email: 'admin@example.com', role: 'user' }));
            mockResetUnverifiedAccount.mockImplementation(async () => { order.push('reset'); return { revokedApiKeys: 2 }; });
            mockLinkIdentity.mockImplementation(async () => { order.push('link'); });
            mockChangeRole.mockImplementation(async () => { order.push('promote'); return null; });
            (generateToken as jest.Mock).mockImplementation(() => { order.push('token'); return 'jwt-token-abc'; });

            const result = await service.findOrCreateOAuthUser('admin@example.com', 'google', 'sub-1', SIGNUP);

            expect(result.success).toBe(true);
            expect(order).toEqual(['reset', 'link', 'promote', 'token']);
            expect(clearSessionsForUser).toHaveBeenCalledWith('user-001');
            expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({
                action: 'user.unverified_credentials_revoked',
                userId: 'user-001',
                details: { provider: 'google', revokedApiKeys: 2 },
            }));
        });

        test('확인된 기존 계정이면 자격증명을 건드리지 않는다', async () => {
            mockGetUserByEmail.mockResolvedValue({ id: 'user-001', email: 'user@example.com', password: 'hash', role: 'user', emailVerified: true });
            mockGetUserById.mockResolvedValue(makePublicUser());
            await service.findOrCreateOAuthUser('user@example.com', 'google', 'sub-1', SIGNUP);
            expect(mockResetUnverifiedAccount).not.toHaveBeenCalled();
            expect(clearSessionsForUser).not.toHaveBeenCalled();
            expect(mockLogAudit).not.toHaveBeenCalled();
        });

        test('폐기에 실패하면 승격도 토큰 발급도 하지 않는다', async () => {
            mockGetUserByEmail.mockResolvedValue({ id: 'user-001', email: 'admin@example.com', password: 'hash', role: 'user', emailVerified: false });
            mockGetUserById.mockResolvedValue(makePublicUser({ email: 'admin@example.com' }));
            mockResetUnverifiedAccount.mockRejectedValue(new Error('db down'));
            await expect(service.findOrCreateOAuthUser('admin@example.com', 'google', 'sub-1', SIGNUP)).rejects.toThrow('db down');
            expect(mockChangeRole).not.toHaveBeenCalled();
            expect(generateToken).not.toHaveBeenCalled();
        });

        test('감사 기록이 실패해도 폐기가 끝난 로그인은 성공한다', async () => {
            mockGetUserByEmail.mockResolvedValue({ id: 'user-001', email: 'user@example.com', password: 'hash', role: 'user', emailVerified: false });
            mockGetUserById.mockResolvedValue(makePublicUser());
            mockLogAudit.mockRejectedValue(new Error('audit down'));
            const result = await service.findOrCreateOAuthUser('user@example.com', 'google', 'sub-1', SIGNUP);
            expect(result.success).toBe(true);
        });

        test('적힌 신원이 있으면 그 계정이다 — 이메일로 찾지도, 만들지도, 다시 적지도 않는다', async () => {
            mockFindIdentity.mockResolvedValue('user-001');
            mockGetUserById.mockResolvedValue(makePublicUser());
            const result = await service.findOrCreateOAuthUser('changed@example.com', 'github', 'sub-1', SIGNUP);
            expect(result).toMatchObject({ success: true, user: { id: 'user-001' } });
            expect(mockFindIdentity).toHaveBeenCalledWith('github', 'sub-1');
            for (const untouched of [mockGetUserByEmail, mockCreateUser, mockLinkIdentity, mockResetUnverifiedAccount]) expect(untouched).not.toHaveBeenCalled();
        });

        test('신원을 적지 못하면 승격도 토큰 발급도 하지 않는다', async () => {
            mockGetUserByEmail.mockResolvedValue({ id: 'user-001', email: 'admin@example.com', password: 'hash', role: 'user', emailVerified: true });
            mockGetUserById.mockResolvedValue(makePublicUser({ email: 'admin@example.com' }));
            mockLinkIdentity.mockRejectedValue(new Error('conflict'));
            await expect(service.findOrCreateOAuthUser('admin@example.com', 'google', 'sub-2', SIGNUP)).rejects.toThrow('conflict');
            expect(mockLinkIdentity).toHaveBeenCalledWith('google', 'sub-2', { userId: 'user-001', email: 'admin@example.com' });
            expect(mockChangeRole).not.toHaveBeenCalled();
            expect(generateToken).not.toHaveBeenCalled();
        });
    });

    // ─────────────────────────────────────────
    // getAvailableProviders
    // ─────────────────────────────────────────
    describe('getAvailableProviders', () => {
        test('설정이 없으면 빈 배열을 반환한다', () => {
            (getConfig as jest.Mock).mockReturnValue({
                adminEmails: '',
                googleClientId: '',
                googleClientSecret: '',
                githubClientId: '',
                githubClientSecret: '',
            });
            const providers = service.getAvailableProviders();
            expect(providers).toEqual([]);
        });

        test('Google 설정이 있으면 google이 포함된다', () => {
            (getConfig as jest.Mock).mockReturnValue({
                adminEmails: '',
                googleClientId: 'gid',
                googleClientSecret: 'gsecret',
                githubClientId: '',
                githubClientSecret: '',
            });
            const providers = service.getAvailableProviders();
            expect(providers).toContain('google');
        });

        test('GitHub 설정이 있으면 github이 포함된다', () => {
            (getConfig as jest.Mock).mockReturnValue({
                adminEmails: '',
                googleClientId: '',
                googleClientSecret: '',
                githubClientId: 'ghid',
                githubClientSecret: 'ghsecret',
            });
            const providers = service.getAvailableProviders();
            expect(providers).toContain('github');
        });

        test('두 설정 모두 있으면 둘 다 포함된다', () => {
            (getConfig as jest.Mock).mockReturnValue({
                adminEmails: '',
                googleClientId: 'gid',
                googleClientSecret: 'gsecret',
                githubClientId: 'ghid',
                githubClientSecret: 'ghsecret',
            });
            const providers = service.getAvailableProviders();
            expect(providers).toContain('google');
            expect(providers).toContain('github');
        });
    });
});

// ─────────────────────────────────────────────
// getAuthService (싱글톤)
// ─────────────────────────────────────────────

describe('getAuthService', () => {
    test('AuthService 인스턴스를 반환한다', () => {
        const svc = getAuthService();
        expect(svc).toBeInstanceOf(AuthService);
    });

    test('같은 인스턴스를 반환한다 (싱글톤)', () => {
        const svc1 = getAuthService();
        const svc2 = getAuthService();
        expect(svc1).toBe(svc2);
    });
});
