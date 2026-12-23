/**
 * OAuth 콜백의 문지기(보안 점검 A1) — 제공자가 이메일을 검증했다고 명시했을 때만 계정에 붙는다.
 *
 * 무DB — pg 는 throw mock 이라 OAuth state 는 인메모리 폴백 경로를 탄다. 제공자 응답은 fetch 스텁이다.
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';

const sampleUser = { id: 'u1', email: 'user@example.com', role: 'user', created_at: '2026-08-16T00:00:00.000Z', is_active: true };

jest.mock('../../auth', () => ({
    requireAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
    optionalAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
    extractToken: () => null,
    setTokenCookie: jest.fn(),
    clearTokenCookie: jest.fn(),
    setRefreshTokenCookie: jest.fn(),
    generateRefreshToken: () => 'refresh',
    generateToken: () => 'access',
}));
const mockFindOrCreate = jest.fn();
jest.mock('../../services/AuthService', () => ({
    getAuthService: () => ({ findOrCreateOAuthUser: (...a: unknown[]) => mockFindOrCreate(...a), getAvailableProviders: () => ['google', 'kakao'] }),
}));
jest.mock('../../data/user-manager', () => ({ getUserManager: () => ({ getUserById: jest.fn() }) }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => { throw new Error('no db in test'); } }));
jest.mock('../../middlewares/rate-limiters', () => ({ authLimiter: (_req: Request, _res: Response, next: NextFunction) => next() }));

const testConfig = {
    port: 0, cookieSecure: false, csrfProtection: 'off', storageBackend: 'memory', oauthRedirectUri: '',
    googleClientId: 'gid', googleClientSecret: 'gsecret', githubClientId: '', githubClientSecret: '', kakaoClientId: 'kid', kakaoClientSecret: 'ksecret',
};
jest.mock('../../config/env', () => ({ getConfig: () => testConfig }));
jest.mock('../../config', () => ({ getConfig: () => testConfig }));

import { createAuthController } from '../../controllers/auth.controller';

type Provider = 'google' | 'kakao';
const realFetch = global.fetch;
let app: express.Express;

beforeAll(() => {
    app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/api/auth', createAuthController(0));
});
beforeEach(() => {
    jest.clearAllMocks();
    mockFindOrCreate.mockResolvedValue({ success: true, token: 'access', user: sampleUser });
});
afterEach(() => { global.fetch = realFetch; });

function stubProvider(userInfo: Record<string, unknown>): void {
    global.fetch = jest.fn()
        .mockResolvedValueOnce({ json: async () => ({ access_token: 'provider-token' }) })
        .mockResolvedValueOnce({ json: async () => userInfo }) as unknown as typeof fetch;
}

/** 브라우저처럼 시작 경로부터 밟는다 — 쿠키를 물고 콜백으로 돌아온다 */
async function loginThrough(provider: Provider, userInfo: Record<string, unknown>) {
    const agent = request.agent(app);
    const start = await agent.get(`/api/auth/login/${provider}`);
    expect(start.status).toBe(302);
    const state = new URL(start.headers.location).searchParams.get('state')!;
    stubProvider(userInfo);
    return agent.get(`/api/auth/callback/${provider}`).query({ code: 'c', state });
}

describe('제공자가 검증한 이메일만 계정에 붙는다', () => {
    test.each([
        ['v2 userinfo — verified_email:true', { email: sampleUser.email, verified_email: true }],
        ['OIDC — email_verified:true', { email: sampleUser.email, email_verified: true }],
    ])('google %s → 통과', async (_name, info) => {
        const r = await loginThrough('google', info);
        expect(r.status).toBe(200);
        expect(mockFindOrCreate).toHaveBeenCalledWith(sampleUser.email, 'google');
    });

    test.each([
        ['verified_email:false', { email: sampleUser.email, verified_email: false }],
        ['email_verified:false', { email: sampleUser.email, email_verified: false }],
        ['필드 없음', { email: sampleUser.email }],
        ['문자열 "true"', { email: sampleUser.email, verified_email: 'true' }],
        ['두 필드가 어긋나면 v2 값을 따른다', { email: sampleUser.email, verified_email: false, email_verified: true }],
    ])('google %s → 거절', async (_name, info) => {
        const r = await loginThrough('google', info);
        expect(r.status).toBe(302);
        expect(r.headers.location).toBe('/login?error=oauth_failed');
        expect(mockFindOrCreate).not.toHaveBeenCalled();
    });

    test('kakao 는 유효·인증이 모두 true 인 이메일만 쓰고, 아니면 회원번호 계정으로 격리한다', async () => {
        await loginThrough('kakao', { id: 77, kakao_account: { email: sampleUser.email, is_email_valid: true, is_email_verified: true } });
        expect(mockFindOrCreate).toHaveBeenLastCalledWith(sampleUser.email, 'kakao');
        await loginThrough('kakao', { id: 77, kakao_account: { email: sampleUser.email, is_email_valid: true } });
        expect(mockFindOrCreate).toHaveBeenLastCalledWith('kakao_77@kakao.local', 'kakao');
    });
});
