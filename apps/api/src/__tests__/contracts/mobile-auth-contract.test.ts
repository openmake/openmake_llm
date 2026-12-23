/**
 * 모바일 인증 (iOS 축 2) — 동작 + 응답 계약 테스트.
 *
 * 무DB — pg 는 throw mock (OAuth state 는 인메모리 폴백 경로), exchange code 는
 * 실제 MemoryStore(KVStore) 로 일회성 시맨틱을 검증한다. validation 은 real(zod 400 검증).
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import type { PublicUser } from '../../data/user-manager';
import { expectContract } from './contract-validator';

const sampleUser: PublicUser = {
    id: 'u1',
    email: 'user@example.com',
    role: 'user',
    created_at: '2026-08-16T00:00:00.000Z',
    is_active: true,
};

const cookieSpies = {
    setTokenCookie: jest.fn(),
    setRefreshTokenCookie: jest.fn(),
};

jest.mock('../../auth', () => ({
    requireAuth: (req: Request, _res: Response, next: NextFunction) => {
        req.user = sampleUser;
        next();
    },
    optionalAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
    extractToken: () => null,
    blacklistToken: jest.fn(),
    // 로그아웃 세션맵 정리는 실제 서명 검증(testConfig.jwtSecret)을 쓴다
    verifySignatureIgnoringExpiry: (t: string) => jest.requireActual('../../auth/auth-core').verifySignatureIgnoringExpiry(t),
    setTokenCookie: (...args: unknown[]) => cookieSpies.setTokenCookie(...args),
    clearTokenCookie: jest.fn(),
    setRefreshTokenCookie: (...args: unknown[]) => cookieSpies.setRefreshTokenCookie(...args),
    generateRefreshToken: () => 'new-refresh-token',
    generateToken: () => 'new-access-token',
    verifyRefreshToken: jest.fn(),
    removeSessionFromMap: jest.fn(),
}));

const mockAuthService = {
    login: jest.fn(),
    getAvailableProviders: () => ['google'],
};
jest.mock('../../services/AuthService', () => ({
    getAuthService: () => mockAuthService,
}));

const mockUserManager = { getUserById: jest.fn() };
jest.mock('../../data/user-manager', () => ({
    getUserManager: () => mockUserManager,
}));

jest.mock('../../services/AuditService', () => ({
    getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }),
}));

// 무DB — helpers 의 oauth_states 접근은 전부 인메모리 폴백으로 유도
jest.mock('../../data/models/unified-database', () => ({
    getPool: () => {
        throw new Error('no db in test');
    },
}));

jest.mock('../../middlewares/refresh-limiter', () => ({ refreshLimiter: (_req: Request, _res: Response, next: NextFunction) => next() }));
jest.mock('../../middlewares/rate-limiters', () => ({
    authLimiter: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

jest.mock('../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools: jest.fn().mockResolvedValue([
            { type: 'function', function: { name: 'web_search', description: '', parameters: {} } },
        ]),
        listTools: jest.fn().mockResolvedValue([]),
        executeTool: jest.fn().mockResolvedValue({ content: [{ type: 'text', text: '결과' }] }),
        getUserToolGroups: () => [],
        normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }),
        callUserServerTool: jest.fn().mockResolvedValue(null),
        runWithUserInputContext: (_c: unknown, fn: () => unknown) => fn(),
        ensureUserToolsForTask: jest.fn().mockResolvedValue(undefined),
        releaseUserToolsForTask: jest.fn().mockResolvedValue(undefined),
        onUserLogin: jest.fn(), onUserLogout: jest.fn(), onChatStart: jest.fn(), onChatEnd: jest.fn(),
        onServerReady: jest.fn(), shutdown: jest.fn(),
    }),
}));

const testConfig = {
    port: 0,
    cookieSecure: false,
    csrfProtection: 'off',
    storageBackend: 'memory',
    googleClientId: 'gid',
    googleClientSecret: 'gsecret',
    oauthRedirectUri: '',
    jwtSecret: 'mobile-contract-test-secret-0000000000',
};
jest.mock('../../config/env', () => ({ getConfig: () => testConfig }));
jest.mock('../../config', () => ({ getConfig: () => testConfig }));

import { createAuthController } from '../../controllers/auth.controller';
import {
    generateSecureState,
    validateAndConsumeState,
    issueMobileExchangeRedirect,
} from '../../controllers/auth-oauth-helpers';
import { verifyRefreshToken, blacklistToken, removeSessionFromMap } from '../../auth';
import { fakeBrowser } from './oauth-browser';

describe('모바일 인증 (iOS 축 2)', () => {
    let app: express.Express;

    beforeAll(() => {
        app = express();
        app.use(cookieParser());
        app.use(express.json());
        app.use('/api/auth', createAuthController(0));
    });

    beforeEach(() => {
        jest.clearAllMocks();
        (verifyRefreshToken as jest.Mock).mockResolvedValue({ userId: 'u1' });
        mockUserManager.getUserById.mockResolvedValue(sampleUser);
    });

    describe('refresh body 모드', () => {
        test('body.refreshToken → 새 refreshToken body 반환 + 쿠키 미설정', async () => {
            const r = await request(app).post('/api/auth/refresh').send({ refreshToken: 'mobile-rt' });
            expect(r.status).toBe(200);
            expect(r.body.data.refreshToken).toBe('new-refresh-token');
            expect(r.headers['set-cookie']).toBeUndefined();
            expect(cookieSpies.setTokenCookie).not.toHaveBeenCalled();
            expect(cookieSpies.setRefreshTokenCookie).not.toHaveBeenCalled();
            expect(blacklistToken).toHaveBeenCalledWith('mobile-rt', 'rotated'); // rotation — 재사용 탐지 대상
            expectContract('/api/auth/refresh', 'post', '200', r.body);
        });

        test('쿠키 모드 기존 동작 무변경 — body 에 refreshToken 없음 + 쿠키 회전', async () => {
            const r = await request(app).post('/api/auth/refresh').set('Cookie', ['refresh_token=web-rt']);
            expect(r.status).toBe(200);
            expect(r.body.data.refreshToken).toBeUndefined();
            expect(cookieSpies.setTokenCookie).toHaveBeenCalled();
            expect(cookieSpies.setRefreshTokenCookie).toHaveBeenCalled();
            expectContract('/api/auth/refresh', 'post', '200', r.body);
        });

        test('무효 refresh token → 401', async () => {
            (verifyRefreshToken as jest.Mock).mockResolvedValue(null);
            const r = await request(app).post('/api/auth/refresh').send({ refreshToken: 'bad' });
            expect(r.status).toBe(401);
            expectContract('/api/auth/refresh', 'post', '401', r.body);
        });

        test('tokens_valid_after 이전에 발급된 refresh token → 401 + 회전 안 함', async () => {
            const validAfter = '2026-10-25T06:00:00.000Z';
            (verifyRefreshToken as jest.Mock).mockResolvedValue({ userId: 'u1', iat: Date.parse(validAfter) / 1000 - 10 });
            mockUserManager.getUserById.mockResolvedValue({ ...sampleUser, tokens_valid_after: validAfter });
            const r = await request(app).post('/api/auth/refresh').send({ refreshToken: 'old-rt' });
            expect(r.status).toBe(401);
            expect(r.body.error.message).toBe('토큰이 무효화되었습니다');
            expect(blacklistToken).not.toHaveBeenCalled();
            expectContract('/api/auth/refresh', 'post', '401', r.body);
        });

        test('tokens_valid_after 이후에 발급된 refresh token → 200', async () => {
            const validAfter = '2026-10-25T06:00:00.000Z';
            (verifyRefreshToken as jest.Mock).mockResolvedValue({ userId: 'u1', iat: Date.parse(validAfter) / 1000 + 10 });
            mockUserManager.getUserById.mockResolvedValue({ ...sampleUser, tokens_valid_after: validAfter });
            const r = await request(app).post('/api/auth/refresh').send({ refreshToken: 'new-rt' });
            expect(r.status).toBe(200);
        });
    });

    describe('login returnRefreshToken', () => {
        test('true → refreshToken body 포함 + 쿠키 미설정', async () => {
            mockAuthService.login.mockResolvedValue({ success: true, token: 'at', user: sampleUser });
            const r = await request(app)
                .post('/api/auth/login')
                .send({ email: 'user@example.com', password: 'pw', returnRefreshToken: true });
            expect(r.status).toBe(200);
            expect(r.body.data.refreshToken).toBe('new-refresh-token');
            expect(cookieSpies.setTokenCookie).not.toHaveBeenCalled();
            expect(cookieSpies.setRefreshTokenCookie).not.toHaveBeenCalled();
            expectContract('/api/auth/login', 'post', '200', r.body);
        });

        test('미지정 → 기존 쿠키 동작 무변경', async () => {
            mockAuthService.login.mockResolvedValue({ success: true, token: 'at', user: sampleUser });
            const r = await request(app)
                .post('/api/auth/login')
                .send({ email: 'user@example.com', password: 'pw' });
            expect(r.status).toBe(200);
            expect(r.body.data.refreshToken).toBeUndefined();
            expect(cookieSpies.setTokenCookie).toHaveBeenCalled();
            expect(cookieSpies.setRefreshTokenCookie).toHaveBeenCalled();
        });
    });

    describe('logout body refreshToken', () => {
        test('body.refreshToken 블랙리스트 처리', async () => {
            // 서명된 fixture — 로그아웃은 서명이 맞는 토큰만 세션맵에서 지운다
            const mobileRt = jwt.sign({ userId: 'u1', jti: 'mobile-rt-jti', type: 'refresh' }, testConfig.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' });
            const r = await request(app).post('/api/auth/logout').send({ refreshToken: mobileRt });
            expect(r.status).toBe(200);
            expect(blacklistToken).toHaveBeenCalledWith(mobileRt);
            expect(removeSessionFromMap).toHaveBeenCalledWith('u1', 'mobile-rt-jti');
        });
    });

    describe('OAuth state client 귀속 (인메모리 폴백 경로)', () => {
        test('client=ios 저장 → 소비 시 client 반환 + 일회성', async () => {
            const browser = fakeBrowser();
            const state = await generateSecureState(browser.res, 'google', 'ios');
            const cookies = browser.req();
            const first = await validateAndConsumeState(cookies, browser.res, state, 'google');
            expect(first).toEqual({ valid: true, client: 'ios' });
            // 재사용 불가 — 쿠키를 다시 실어도
            const second = await validateAndConsumeState(cookies, browser.res, state, 'google');
            expect(second.valid).toBe(false);
        });

        test('client 미지정 = 웹 (null)', async () => {
            const browser = fakeBrowser();
            const state = await generateSecureState(browser.res, 'google');
            expect(await validateAndConsumeState(browser.req(), browser.res, state, 'google')).toEqual({ valid: true, client: null });
        });
    });

    describe('mobile exchange', () => {
        /** issueMobileExchangeRedirect 로 실제 발급된 code 를 캡처 */
        async function issueCode(): Promise<string> {
            const redirect = jest.fn();
            await issueMobileExchangeRedirect(
                { redirect } as unknown as Response, 'u1', 'google');
            const target: string = redirect.mock.calls[0][0];
            expect(target).toMatch(/^openmake:\/\/auth\/callback\?code=[0-9a-f]{64}$/);
            return target.split('code=')[1];
        }

        test('정상 교환 → 토큰 3종 body 반환, 쿠키 미설정', async () => {
            const code = await issueCode();
            const r = await request(app).post('/api/auth/mobile/exchange').send({ code });
            expect(r.status).toBe(200);
            expect(r.body.data.token).toBe('new-access-token');
            expect(r.body.data.refreshToken).toBe('new-refresh-token');
            expect(r.body.data.user.id).toBe('u1');
            expect(r.headers['set-cookie']).toBeUndefined();
            expectContract('/api/auth/mobile/exchange', 'post', '200', r.body);
        });

        test('코드 재사용 → 401 (일회성)', async () => {
            const code = await issueCode();
            await request(app).post('/api/auth/mobile/exchange').send({ code });
            const r = await request(app).post('/api/auth/mobile/exchange').send({ code });
            expect(r.status).toBe(401);
            expectContract('/api/auth/mobile/exchange', 'post', '401', r.body);
        });

        test('존재하지 않는 코드 → 401', async () => {
            const r = await request(app)
                .post('/api/auth/mobile/exchange')
                .send({ code: 'f'.repeat(64) });
            expect(r.status).toBe(401);
            expectContract('/api/auth/mobile/exchange', 'post', '401', r.body);
        });

        test('형식 오류 코드 → 400 (zod)', async () => {
            const r = await request(app).post('/api/auth/mobile/exchange').send({ code: 'short' });
            expect(r.status).toBe(400);
            expectContract('/api/auth/mobile/exchange', 'post', '400', r.body);
        });

        test('TTL 만료 코드 → 401', async () => {
            const { getKeyValueStore } = await import('../../storage');
            const { MOBILE_AUTH } = await import('../../config/security');
            const code = 'a'.repeat(64);
            await getKeyValueStore().set(
                MOBILE_AUTH.EXCHANGE_KEY_PREFIX + code,
                { userId: 'u1', provider: 'google' },
                10, // 10ms 만료
            );
            await new Promise((resolve) => setTimeout(resolve, 30));
            const r = await request(app).post('/api/auth/mobile/exchange').send({ code });
            expect(r.status).toBe(401);
        });

        test('토큰 무효화 이전에 발급된 코드 → 401, 이후에 발급된 코드 → 200 (보안 점검 A1-1)', async () => {
            const planted = await issueCode();
            mockUserManager.getUserById.mockResolvedValue({ ...sampleUser, tokens_valid_after: new Date(Date.now() + 5_000).toISOString() });
            expect((await request(app).post('/api/auth/mobile/exchange').send({ code: planted })).status).toBe(401);
            mockUserManager.getUserById.mockResolvedValue({ ...sampleUser, tokens_valid_after: new Date(Date.now() - 5_000).toISOString() });
            const fresh = await issueCode();
            expect((await request(app).post('/api/auth/mobile/exchange').send({ code: fresh })).status).toBe(200);
        });

        test('비활성 사용자 → 401', async () => {
            mockUserManager.getUserById.mockResolvedValue({ ...sampleUser, is_active: false });
            const code = await issueCode();
            const r = await request(app).post('/api/auth/mobile/exchange').send({ code });
            expect(r.status).toBe(401);
        });
    });
});
