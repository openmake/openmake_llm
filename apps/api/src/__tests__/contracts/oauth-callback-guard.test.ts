/**
 * OAuth 콜백의 문지기(보안 점검 A1) — 제공자가 이메일을 검증했다고 명시했을 때만 계정에 붙고,
 * 로그인을 시작한 브라우저가 돌아왔을 때만 state 를 받는다.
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
/** 이미 계정이 있는 이메일 */
const mockAccounts = new Set<string>();
jest.mock('../../data/user-manager', () => ({
    getUserManager: () => ({ getUserById: jest.fn(), getUserByEmail: async (email: string) => (mockAccounts.has(email) ? { id: 'u1', email } : null) }),
}));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => { throw new Error('no db in test'); } }));
jest.mock('../../middlewares/refresh-limiter', () => ({ refreshLimiter: (_req: Request, _res: Response, next: NextFunction) => next() }));
jest.mock('../../middlewares/rate-limiters', () => ({ authLimiter: (_req: Request, _res: Response, next: NextFunction) => next() }));

const testConfig = {
    port: 0, cookieSecure: false, csrfProtection: 'off', storageBackend: 'memory', oauthRedirectUri: '',
    googleClientId: 'gid', googleClientSecret: 'gsecret', githubClientId: 'hid', githubClientSecret: 'hsecret', kakaoClientId: 'kid', kakaoClientSecret: 'ksecret',
};
jest.mock('../../config/env', () => ({ getConfig: () => testConfig }));
jest.mock('../../config', () => ({ getConfig: () => testConfig }));

import { createAuthController } from '../../controllers/auth.controller';
import { OAuthIdentityConflictError } from '../../data/oauth-identities';

type Provider = 'google' | 'github' | 'kakao';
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
    mockAccounts.clear();
    mockFindOrCreate.mockResolvedValue({ success: true, token: 'access', user: sampleUser });
});
afterEach(() => { global.fetch = realFetch; });

function stubProvider(userInfo: unknown): void {
    global.fetch = jest.fn()
        .mockResolvedValueOnce({ json: async () => ({ access_token: 'provider-token' }) })
        .mockResolvedValueOnce({ json: async () => userInfo }) as unknown as typeof fetch;
}

/** GitHub — 주소마다 답한다. 공개 프로필 이메일(/user)은 확인 여부를 알려 주지 않는다 */
function stubGithub(profileEmail: string | null, emails: unknown, id: number | null = 7): void {
    global.fetch = jest.fn(async (url: string) => ({
        json: async () => (url.endsWith('/user/emails') ? emails : url.endsWith('/user') ? { id, login: 'octo', email: profileEmail } : { access_token: 'provider-token' }),
    })) as unknown as typeof fetch;
}

/** 브라우저처럼 시작 경로부터 밟는다 — 쿠키를 물고 콜백으로 돌아온다 */
async function loginThrough(provider: Provider, userInfo: unknown) {
    const agent = request.agent(app);
    const start = await agent.get(`/api/auth/login/${provider}`);
    expect(start.status).toBe(302);
    const state = new URL(start.headers.location).searchParams.get('state')!;
    if (typeof userInfo === 'function') userInfo();
    else stubProvider(userInfo);
    return agent.get(`/api/auth/callback/${provider}`).query({ code: 'c', state });
}

describe('제공자가 검증한 이메일만 계정에 붙는다', () => {
    test.each([
        ['v2 userinfo — verified_email:true', { id: '1001', email: sampleUser.email, verified_email: true }],
        ['OIDC — email_verified:true', { sub: '1001', email: sampleUser.email, email_verified: true }],
    ])('google %s → 통과', async (_name, info) => {
        const r = await loginThrough('google', info);
        expect(r.status).toBe(200);
        expect(mockFindOrCreate).toHaveBeenCalledWith(sampleUser.email, 'google', '1001');
    });

    test.each([
        ['verified_email:false', { id: '1001', email: sampleUser.email, verified_email: false }],
        ['email_verified:false', { id: '1001', email: sampleUser.email, email_verified: false }],
        ['필드 없음', { id: '1001', email: sampleUser.email }],
        ['문자열 "true"', { id: '1001', email: sampleUser.email, verified_email: 'true' }],
        ['두 필드가 어긋나면 v2 값을 따른다', { id: '1001', email: sampleUser.email, verified_email: false, email_verified: true }],
    ])('google %s → 거절', async (_name, info) => {
        const r = await loginThrough('google', info);
        expect(r.status).toBe(302);
        expect(r.headers.location).toBe('/login?error=oauth_failed');
        expect(mockFindOrCreate).not.toHaveBeenCalled();
    });

    test('github 는 공개 프로필 이메일이 아니라 확인된 기본 이메일로 붙는다', async () => {
        const r = await loginThrough('github', () => stubGithub('public@example.com', [
            { email: 'public@example.com', primary: false, verified: false }, { email: sampleUser.email, primary: true, verified: true },
        ]));
        expect(r.status).toBe(200);
        expect(r.text).toContain('content="0;url=/?auth=callback"');
        expect(mockFindOrCreate.mock.calls).toEqual([[sampleUser.email, 'github', '7']]);
    });

    test.each([
        ['기본 이메일이 미확인', [{ email: sampleUser.email, primary: true, verified: false }]],
        ['확인된 이메일이 기본이 아님', [{ email: sampleUser.email, primary: false, verified: true }]],
        ['목록이 비었음', []],
        ['목록 조회 거절', { message: 'Not Found' }],
    ])('github %s → 거절하고 이유를 알린다', async (_name, emails) => {
        const r = await loginThrough('github', () => stubGithub(sampleUser.email, emails));
        expect(r.status).toBe(302);
        expect(r.headers.location).toBe('/login?error=email_required');
        expect(mockFindOrCreate).not.toHaveBeenCalled();
    });

    test('kakao 는 유효·인증이 모두 true 인 이메일만 쓰고, 아니면 회원번호 계정으로 격리한다', async () => {
        await loginThrough('kakao', { id: 77, kakao_account: { email: sampleUser.email, is_email_valid: true, is_email_verified: true } });
        expect(mockFindOrCreate).toHaveBeenLastCalledWith(sampleUser.email, 'kakao', '77');
        await loginThrough('kakao', { id: 77, kakao_account: { email: sampleUser.email, is_email_valid: true } });
        expect(mockFindOrCreate).toHaveBeenLastCalledWith('kakao_77@kakao.local', 'kakao', '77');
    });
});

describe('제공자의 사용자 번호를 함께 넘긴다', () => {
    test.each([
        ['google', { email: sampleUser.email, verified_email: true }],
        ['kakao', { kakao_account: { email: sampleUser.email, is_email_valid: true, is_email_verified: true } }],
        ['github', () => stubGithub(null, [{ email: sampleUser.email, primary: true, verified: true }], null)],
    ] as Array<[Provider, unknown]>)('%s 응답에 번호가 없으면 이메일만으로 붙지 않고 실패한다', async (provider, info) => {
        const r = await loginThrough(provider, info);
        expect(r.headers.location).toBe('/login?error=oauth_failed');
        expect(mockFindOrCreate).not.toHaveBeenCalled();
    });

    test.each([
        ['google', { id: '1001', email: sampleUser.email, verified_email: true }],
        ['kakao', { id: 77 }],
        ['github', () => stubGithub(null, [{ email: sampleUser.email, primary: true, verified: true }])],
    ] as Array<[Provider, unknown]>)('%s 같은 이메일의 계정에 다른 신원이 있어 거절되면 그 이유로 돌려보낸다', async (provider, info) => {
        mockFindOrCreate.mockRejectedValue(new OAuthIdentityConflictError(provider, 'u1'));
        const r = await loginThrough(provider, info);
        expect(r.status).toBe(302);
        expect(r.headers.location).toBe('/login?error=account_conflict');
        expect(r.headers['set-cookie']?.toString() ?? '').not.toMatch(/auth_token|refresh/);
    });
});

describe('확인된 주소가 여럿이면 이미 쓰던 계정으로 들어간다', () => {
    const PUBLIC = 'public@example.com';
    const github = (profileEmail: string | null, publicVerified = true) => loginThrough('github', () => stubGithub(profileEmail, [
        { email: PUBLIC, primary: false, verified: publicVerified }, { email: sampleUser.email, primary: true, verified: true },
    ]));

    test('github 공개 이메일이 확인된 주소이고 그 계정이 있으면 그 계정이다 — 기본 이메일의 계정이 따로 있어도', async () => {
        mockAccounts.add(PUBLIC).add(sampleUser.email);
        await github('Public@example.com');
        expect(mockFindOrCreate.mock.calls).toEqual([[PUBLIC, 'github', '7']]);
    });

    test.each([
        ['그 주소의 계정이 없으면', PUBLIC, true, false],
        ['공개하지 않았으면', null, true, true],
        ['확인되지 않은 주소면 — 남의 계정', PUBLIC, false, true],
    ])('github 공개 이메일이라도 %s 기본 이메일이다', async (_name, profileEmail, verified, exists) => {
        if (exists) mockAccounts.add(PUBLIC);
        await github(profileEmail, verified);
        expect(mockFindOrCreate.mock.calls).toEqual([[sampleUser.email, 'github', '7']]);
    });

    test('github 프로필 조회가 거절되면 새 계정을 만들지 않고 실패한다', async () => {
        const r = await loginThrough('github', () => {
            global.fetch = jest.fn(async (url: string) => ({
                json: async () => (url.endsWith('/user/emails') ? [{ email: PUBLIC, primary: false, verified: true }, { email: sampleUser.email, primary: true, verified: true }]
                    : url.endsWith('/user') ? { message: 'rate limited' } : { access_token: 'provider-token' }),
            })) as unknown as typeof fetch;
        });
        expect(r.headers.location).toBe('/login?error=oauth_failed');
        expect(mockFindOrCreate).not.toHaveBeenCalled();
    });

    const kakao = () => loginThrough('kakao', { id: 77, kakao_account: { email: sampleUser.email, is_email_valid: true, is_email_verified: true } });

    test('kakao 회원번호 계정을 쓰던 사람이 이메일을 인증해도 쓰던 계정이다', async () => {
        mockAccounts.add('kakao_77@kakao.local');
        await kakao();
        expect(mockFindOrCreate).toHaveBeenLastCalledWith('kakao_77@kakao.local', 'kakao', '77');
    });

    test('kakao 인증된 이메일의 계정이 이미 있으면 그 계정이다', async () => {
        mockAccounts.add('kakao_77@kakao.local').add(sampleUser.email);
        await kakao();
        expect(mockFindOrCreate).toHaveBeenLastCalledWith(sampleUser.email, 'kakao', '77');
    });
});

describe('state 는 로그인을 시작한 브라우저에서만 통한다', () => {
    const VERIFIED = { id: '1001', email: sampleUser.email, verified_email: true };

    /** 시작만 하고 콜백 직전에 멈춘다 */
    async function begin(query = ''): Promise<{ state: string; cookie: string; setCookie: string }> {
        const start = await request(app).get(`/api/auth/login/google${query}`);
        expect(start.status).toBe(302);
        const setCookie = start.headers['set-cookie'][0];
        return { state: new URL(start.headers.location).searchParams.get('state')!, cookie: setCookie.split(';')[0], setCookie };
    }
    function finish(state: string, cookie?: string) {
        stubProvider(VERIFIED);
        const r = request(app).get('/api/auth/callback/google').query({ code: 'c', state });
        return cookie ? r.set('Cookie', cookie) : r;
    }
    function expectRefused(r: { status: number; headers: Record<string, string> }): void {
        expect(r.status).toBe(302);
        expect(r.headers.location).toMatch(/^\/login\?error=/);
        expect(mockFindOrCreate).not.toHaveBeenCalled();
        expect(global.fetch).not.toHaveBeenCalled(); // 남의 인가 코드를 토큰으로 바꾸지도 않는다
    }

    test('시작할 때 콜백에만 실리는 짧은 HttpOnly·Lax 쿠키를 심고, state 와 쿠키 값은 다르다', async () => {
        const { state, cookie, setCookie } = await begin();
        expect(setCookie).toMatch(/^oauth_state=[\w-]{43};/);
        expect(setCookie).toMatch(/; Max-Age=300;/);
        expect(setCookie).toMatch(/; Path=\/api\/auth\/callback;/);
        expect(setCookie).toMatch(/; HttpOnly/);
        expect(setCookie).toMatch(/; SameSite=Lax/);
        expect(setCookie).not.toMatch(/Secure/);
        expect(cookie).not.toContain(state);
    });

    test('COOKIE_SECURE 이고 로컬이 아니면 Secure 를 붙인다', async () => {
        testConfig.cookieSecure = true;
        try {
            const r = await request(app).get('/api/auth/login/google').set('Host', 'chat.example.com');
            expect(r.headers['set-cookie'][0]).toMatch(/; Secure/);
        } finally { testConfig.cookieSecure = false; }
    });

    test('같은 브라우저 → 통과하고 쿠키를 지운다', async () => {
        const { state, cookie } = await begin();
        const r = await finish(state, cookie);
        expect(r.status).toBe(200);
        expect(mockFindOrCreate).toHaveBeenCalledTimes(1);
        expect(String(r.headers['set-cookie'])).toMatch(/oauth_state=; Path=\/api\/auth\/callback; Expires=Thu, 01 Jan 1970/);
    });

    test('쿠키 없는 브라우저(남이 넘긴 콜백 주소) → 거절', async () => {
        const { state } = await begin();
        expectRefused(await finish(state));
    });

    test('다른 흐름의 쿠키를 가진 브라우저 → 거절하고, 그 state 는 다시 쓸 수 없다', async () => {
        const attacker = await begin();
        const victim = await begin();
        expectRefused(await finish(attacker.state, victim.cookie));
        expectRefused(await finish(attacker.state, attacker.cookie));
    });

    test('iOS 흐름도 같은 브라우저 세션이면 앱으로 코드를 보내고, 아니면 거절한다', async () => {
        const ok = await begin('?client=ios');
        expect((await finish(ok.state, ok.cookie)).headers.location).toMatch(/^openmake:\/\/auth\/callback\?code=/);
        mockFindOrCreate.mockClear();
        const { state } = await begin('?client=ios');
        expectRefused(await finish(state));
    });
});

describe('콜백이 대표 주소로 고정된 배포에 다른 주소로 들어오면 대표 주소에서 시작한다', () => {
    beforeEach(() => { testConfig.oauthRedirectUri = 'https://chat.example.com/api/auth/callback/google'; });
    afterEach(() => { testConfig.oauthRedirectUri = ''; });

    test('쿠키를 심지 않고 대표 주소의 같은 시작 경로로 옮긴다(client 유지)', async () => {
        const r = await request(app).get('/api/auth/login/kakao?client=ios').set('Host', 'other.example.com');
        expect(r.status).toBe(302);
        expect(r.headers.location).toBe('https://chat.example.com/api/auth/login/kakao?client=ios&canonical=1');
        expect(r.headers['set-cookie']).toBeUndefined();
    });

    test('옮겨 온 요청은 다시 옮기지 않는다 — 원래 host 를 넘기지 않는 프록시 뒤에서도 돌지 않는다', async () => {
        const r = await request(app).get('/api/auth/login/google?canonical=1').set('Host', '127.0.0.1:52416');
        expect(new URL(r.headers.location).hostname).toBe('accounts.google.com');
        expect(r.headers['set-cookie'][0]).toMatch(/^oauth_state=/);
    });
});
