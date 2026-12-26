/**
 * 소셜 첫 가입의 흐름 — 콜백은 계정을 만들지 않고 확인 화면으로 보내고, 확인 화면의 요청이 가입과 로그인을 마친다.
 *
 * 무DB — OAuth state 는 인메모리 폴백, 맡긴 신원은 실제 MemoryStore. 제공자 응답은 fetch 스텁이다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';

const user = { id: 'u1', email: 'new@example.com', role: 'user', created_at: '2026-08-16T00:00:00.000Z', is_active: true };
const pass = (_req: Request, _res: Response, next: NextFunction) => next();
const mockSetToken = jest.fn();
const mockSetRefresh = jest.fn();
jest.mock('../../auth', () => ({
    requireAuth: pass, optionalAuth: pass, extractToken: () => null, clearTokenCookie: jest.fn(),
    setTokenCookie: (...a: unknown[]) => mockSetToken(...a), setRefreshTokenCookie: (...a: unknown[]) => mockSetRefresh(...a),
    generateRefreshToken: () => 'refresh', generateToken: () => 'access',
}));
const mockFindOrCreate = jest.fn();
jest.mock('../../services/AuthService', () => ({
    getAuthService: () => ({ findOrCreateOAuthUser: (...a: unknown[]) => mockFindOrCreate(...a), getAvailableProviders: () => ['google'] }),
}));
jest.mock('../../data/user-manager', () => ({ getUserManager: () => ({ getUserById: jest.fn(), getUserByEmail: async () => null }) }));
const mockLogAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: mockLogAudit }) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => { throw new Error('no db in test'); } }));
jest.mock('../../middlewares/refresh-limiter', () => ({ refreshLimiter: pass }));
jest.mock('../../middlewares/rate-limiters', () => ({ authLimiter: pass }));
jest.mock('../../config/security', () => ({
    ...jest.requireActual('../../config/security'),
    SSO_CLIENTS: { bench: { redirectUri: 'https://bench.example.com/auth/callback' } },
}));
const testConfig = {
    port: 0, cookieSecure: false, csrfProtection: 'off', storageBackend: 'memory', oauthRedirectUri: '',
    googleClientId: 'gid', googleClientSecret: 'gs', githubClientId: '', githubClientSecret: '', kakaoClientId: 'kid', kakaoClientSecret: 'ks',
};
jest.mock('../../config/env', () => ({ getConfig: () => testConfig }));
jest.mock('../../config', () => ({ getConfig: () => testConfig }));

import { createAuthController } from '../../controllers/auth.controller';
import { getKeyValueStore } from '../../storage';

const SIGNUP = '/api/auth/oauth/signup';
const FORM = { birthDate: '1990-01-01', agreedToTerms: true, agreedToPrivacy: true, consentLocale: 'en' };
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
    // 진짜 서비스처럼 — 가입 정보가 없으면 만들지 않는다
    mockFindOrCreate.mockImplementation(async (_email, _provider, _subject, signup) => (signup ? { success: true, token: 'access', user } : { success: false, needsSignup: true }));
});
afterEach(() => { global.fetch = realFetch; });

/** 화면처럼 — 읽은 번호를 함께 낸다 */
const submit = async (agent: ReturnType<typeof request.agent>, patch: object = {}) => {
    const { id } = (await agent.get(SIGNUP)).body.data ?? { id: 'none' };
    return agent.post(SIGNUP).set('User-Agent', 'jest').send({ ...FORM, id, ...patch });
};

async function callback(client = '', provider: 'google' | 'kakao' = 'google') {
    const agent = request.agent(app);
    const start = await agent.get(`/api/auth/login/${provider}${client}`);
    const state = new URL(start.headers.location).searchParams.get('state')!;
    global.fetch = jest.fn()
        .mockResolvedValueOnce({ json: async () => ({ access_token: 't' }) })
        .mockResolvedValueOnce({ json: async () => (provider === 'google' ? { id: '1001', email: user.email, verified_email: true } : { id: 77 }) }) as unknown as typeof fetch;
    return { agent, response: await agent.get(`/api/auth/callback/${provider}`).query({ code: 'c', state }) };
}

describe('소셜 첫 가입', () => {
    test('콜백은 로그인시키지 않고 확인 화면으로 보낸다 — 표는 HttpOnly 쿠키에만 있다', async () => {
        const { response } = await callback();
        expect(response.status).toBe(200);
        expect(response.text).toContain('content="0;url=/register/social"');
        const cookie = ([] as string[]).concat(response.headers['set-cookie']).find((c) => c.startsWith('oauth_signup='))!;
        expect(cookie).toMatch(/HttpOnly/);
        expect(cookie).toMatch(/Path=\/api\/auth\/oauth\/signup/);
        expect(response.text).not.toContain(cookie.split(/[=;]/)[1]);
        expect(mockSetToken).not.toHaveBeenCalled();
    });

    test('확인 화면은 어느 계정으로 가입하는지 읽는다 — 회원번호로 만든 주소는 보이지 않는다', async () => {
        const google = await callback();
        expect((await google.agent.get(SIGNUP)).body.data).toEqual({ id: expect.any(String), provider: 'google', email: user.email });
        const kakao = await callback('', 'kakao');
        expect((await kakao.agent.get(SIGNUP)).body.data).toEqual({ id: expect.any(String), provider: 'kakao', email: null });
    });

    test('가입하면 맡겨 둔 신원으로 계정을 만들고 로그인한다 — 화면이 보낸 이메일은 쓰지 않는다', async () => {
        const { agent } = await callback();
        const r = await submit(agent, { email: 'victim@example.com', subject: '1', provider: 'kakao' });
        expect(r.status).toBe(200);
        expect(r.body.data).toEqual({ next: '/?auth=callback' });
        expect(mockFindOrCreate).toHaveBeenLastCalledWith(user.email, 'google', '1001',
            { birthDate: '1990-01-01', consentLocale: 'en', consentIp: expect.any(String), consentUserAgent: 'jest' });
        expect(mockSetToken).toHaveBeenCalledWith(expect.anything(), 'access');
        expect(mockSetRefresh).toHaveBeenCalledWith(expect.anything(), 'refresh');
        expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'login.succeeded' }));
    });

    test('표는 한 번만 쓴다', async () => {
        const { agent } = await callback();
        const { id } = (await agent.get(SIGNUP)).body.data;
        expect((await agent.post(SIGNUP).send({ ...FORM, id })).status).toBe(200);
        expect((await agent.post(SIGNUP).send({ ...FORM, id })).status).toBe(404);
        expect((await agent.get(SIGNUP)).status).toBe(404);
    });

    test('같은 표로 동시에 내도 한 번만 가입한다', async () => {
        const { agent, response } = await callback();
        const cookie = ([] as string[]).concat(response.headers['set-cookie']).find((c) => c.startsWith('oauth_signup='))!.split(';')[0];
        const { id } = (await agent.get(SIGNUP)).body.data;
        mockFindOrCreate.mockClear();
        const send = () => request(app).post(SIGNUP).set('Cookie', cookie).send({ ...FORM, id });
        expect((await Promise.all([send(), send(), send()])).map((r) => r.status).sort()).toEqual([200, 404, 404]);
        expect(mockFindOrCreate).toHaveBeenCalledTimes(1);
    });

    test('가입하다 오류가 나면 표를 놓아 다시 낼 수 있다', async () => {
        const { agent } = await callback();
        mockFindOrCreate.mockRejectedValueOnce(new Error('db down'));
        expect((await submit(agent)).status).toBe(500);
        expect((await submit(agent)).status).toBe(200);
    });

    test('표를 맡은 기록에 만료를 적지 못하면 놓아 다시 낼 수 있다', async () => {
        const { agent } = await callback();
        const expire = jest.spyOn(getKeyValueStore(), 'expire').mockRejectedValueOnce(new Error('store down'));
        expect((await submit(agent)).status).toBe(500);
        expire.mockRestore();
        expect((await submit(agent)).status).toBe(200);
    });

    test('다른 창에서 새로 시작한 가입을 먼저 연 화면의 동의로 마치지 않는다', async () => {
        const { agent } = await callback();
        const { id } = (await agent.get(SIGNUP)).body.data;
        const other = await callback('', 'kakao');
        const cookie = ([] as string[]).concat(other.response.headers['set-cookie']).find((c) => c.startsWith('oauth_signup='))!.split(';')[0];
        mockFindOrCreate.mockClear();
        expect((await request(app).post(SIGNUP).set('Cookie', cookie).send({ ...FORM, id })).status).toBe(404);
        expect(mockFindOrCreate).not.toHaveBeenCalled();
    });

    test('나이 때문에 거절되면 까닭을 알리고, 날짜를 고쳐 다시 낼 수 있다', async () => {
        const { agent } = await callback();
        mockFindOrCreate.mockResolvedValueOnce({ success: false, error: '거절', errorDetails: { reason: 'MINIMUM_AGE_REQUIRED', minAge: 14 } });
        const refused = await submit(agent, { birthDate: '2020-01-01' });
        expect(refused.status).toBe(400);
        expect(refused.body.error.details).toEqual({ reason: 'MINIMUM_AGE_REQUIRED', minAge: 14 });
        expect(mockSetToken).not.toHaveBeenCalled();
        expect((await submit(agent)).status).toBe(200);
    });

    test.each([
        ['약관에 동의하지 않음', { agreedToTerms: false }],
        ['처리방침에 동의하지 않음', { agreedToPrivacy: undefined }],
        ['생년월일 없음', { birthDate: undefined }],
        ['없는 날짜', { birthDate: '2020-99-99' }],
        ['2월 30일', { birthDate: '1990-02-30' }],
        ['0년', { birthDate: '0000-01-01' }],
        ['어느 가입인지 없음', { id: undefined }],
    ])('%s → 400, 계정을 만들지 않는다', async (_name, patch) => {
        const { agent } = await callback();
        mockFindOrCreate.mockClear();
        expect((await submit(agent, patch)).status).toBe(400);
        expect(mockFindOrCreate).not.toHaveBeenCalled();
    });

    test('표가 없거나 지어낸 브라우저는 404', async () => {
        expect((await request(app).get(SIGNUP)).status).toBe(404);
        expect((await request(app).post(SIGNUP).set('Cookie', 'oauth_signup=made-up').send({ ...FORM, id: 'x' })).status).toBe(404);
        expect(mockFindOrCreate).not.toHaveBeenCalled();
    });

    test('iOS 앱에서 시작했으면 가입한 뒤 앱으로 돌아가는 주소를 준다 — 쿠키는 심지 않는다', async () => {
        const { agent, response } = await callback('?client=ios');
        expect(response.text).toContain('content="0;url=/register/social?client=ios"');
        const r = await submit(agent);
        expect(r.body.data.next).toMatch(/^openmake:\/\/auth\/callback\?code=[0-9a-f]{64}$/);
        expect(mockSetToken).not.toHaveBeenCalled();
    });

    test('웹 SSO 로 시작했으면 등록된 주소로 돌아간다', async () => {
        const { agent, response } = await callback('?client=bench');
        expect(response.text).toContain('content="0;url=/register/social?client=bench"');
        const r = await submit(agent);
        expect(r.body.data.next).toMatch(/^https:\/\/bench\.example\.com\/auth\/callback\?code=[0-9a-f]{64}$/);
        expect(mockSetToken).not.toHaveBeenCalled();
    });
});

describe('이메일 가입의 생년월일', () => {
    test('없는 날짜는 나이를 셀 수 없으므로 받지 않는다', async () => {
        const r = await request(app).post('/api/auth/register')
            .send({ username: 'tester', email: 'a@example.com', password: 'Secure@123', agreedToTerms: true, agreedToPrivacy: true, birthDate: '2020-99-99' });
        expect(r.status).toBe(400);
    });
});
