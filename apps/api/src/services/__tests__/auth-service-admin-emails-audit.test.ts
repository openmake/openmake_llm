/**
 * ADMIN_EMAILS 에 적힌 이메일로 로그인해 관리자가 되면 감사 기록이 남는다 — 이미 있던 계정이든 이때 만든 계정이든.
 */
const mockManager = { getUserById: jest.fn(), getUserByEmail: jest.fn(), createUser: jest.fn(), changeRole: jest.fn(), updateLastLogin: jest.fn() };
const mockLinked = jest.fn();
const mockLog = jest.fn();
jest.mock('../../data/user-manager', () => ({ getUserManager: () => mockManager, USER_ROLES: { ADMIN: 'admin', USER: 'user', GUEST: 'guest' } }));
jest.mock('../../auth', () => ({ generateToken: () => 'jwt-token', clearSessionsForUser: jest.fn() }));
jest.mock('../../config/env', () => ({ getConfig: () => ({ adminEmails: 'chief@example.com' }) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../data/retry-wrapper', () => ({ withTransaction: (_pool: unknown, run: (client: unknown) => unknown) => run({ query: async () => ({ rows: [] }) }) }));
jest.mock('../../data/oauth-identities', () => ({ findOAuthIdentityUserId: () => mockLinked(), linkOAuthIdentity: async () => undefined }));
jest.mock('../../utils/logger', () => ({ createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }) }));
jest.mock('../AuditService', () => ({ getAuditService: () => ({ logAudit: mockLog }) }));

import { AuthService } from '../AuthService';

/** 소셜 첫 가입 확인 화면에서 받은 것 */
const SIGNUP = { birthDate: '1990-01-01', consentLocale: 'ko' };

const account = (role: string, email = 'chief@example.com') => ({ id: 'u-1', email, role, is_active: true });
const login = (email = 'chief@example.com') => new AuthService().findOrCreateOAuthUser(email, 'google', 'sub-1', SIGNUP);
const promoted = () => mockLog.mock.calls.map(([e]) => [e.action, e.userId, e.resourceId, e.details.newRole, e.details.via]);
const ONCE = [['user.role_changed', 'u-1', 'u-1', 'admin', 'admin_emails']];

describe('ADMIN_EMAILS 로 관리자가 된 것의 감사 기록', () => {
    beforeEach(() => {
        for (const f of [...Object.values(mockManager), mockLinked, mockLog]) f.mockReset().mockResolvedValue(undefined);
    });

    it('있던 계정이 관리자로 올라가면 남고, 이미 관리자면 남지 않는다', async () => {
        mockLinked.mockResolvedValue('u-1');
        mockManager.getUserById.mockImplementation(async () => account('user'));
        await login();
        expect(mockManager.changeRole).toHaveBeenCalledWith('u-1', 'admin');
        expect(promoted()).toEqual(ONCE);
        mockManager.getUserById.mockImplementation(async () => account('admin'));
        await login();
        expect(promoted()).toEqual(ONCE);
    });

    it('이때 관리자로 만든 계정도 남고, 목록에 없는 이메일은 남지 않는다', async () => {
        mockManager.createUser.mockImplementation(async ({ role, email }: { role: string; email: string }) => account(role, email));
        await login();
        expect(promoted()).toEqual(ONCE);
        await login('someone@example.com');
        expect(promoted()).toEqual(ONCE);
    });

    it('기록이 실패해도 로그인은 막지 않는다', async () => {
        mockLinked.mockResolvedValue('u-1');
        mockManager.getUserById.mockImplementation(async () => account('user'));
        mockLog.mockRejectedValue(new Error('감사 표에 쓰지 못함'));
        await expect(login()).resolves.toMatchObject({ success: true, token: 'jwt-token' });
    });
});
