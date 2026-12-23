/**
 * NODE_ENV 가 비었거나 development·test 가 아니면 운영으로 본다(보안 점검 G-4) — 판정은 config/secure-defaults isRelaxedEnv 하나다.
 */
import express from 'express';
import request from 'supertest';
import { envSchema, resolveBlacklistFailMode } from '../env.schema';
import { validateConfig } from '../env-validate';
import { DEFAULT_CONFIG } from '../env-defaults';
import { getConfig, resetConfig, type EnvConfig } from '../env';
import { hashApiKey } from '../../auth/api-key-utils';
import { setupSwaggerRoutes } from '../../swagger';

const UNKNOWN = [undefined, '', 'staging', 'uat'] as const;
const RELAXED = ['development', 'test'] as const;
const SECRET = 'a'.repeat(64);
const SAVED = { ...process.env };

/** process.env 를 바꾸고 설정을 처음부터 다시 읽는다. COOKIE_SECURE 는 운영 검사를 통과하도록 켜 둔다 */
function useEnv(nodeEnv: string | undefined, overrides: Record<string, string> = {}): void {
    process.env = { ...SAVED, JWT_SECRET: SECRET, TOKEN_ENCRYPTION_KEY: SECRET, API_KEY_PEPPER: 'pepper', COOKIE_SECURE: 'true', CORS_ORIGINS: 'https://example.com', ...overrides };
    if (nodeEnv === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
    else (process.env as Record<string, string>).NODE_ENV = nodeEnv;
    resetConfig();
}

let warn: jest.SpyInstance;
beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { warn.mockRestore(); process.env = { ...SAVED }; resetConfig(); });

describe('설정 읽기', () => {
    it.each(UNKNOWN)('NODE_ENV=%s — 시크릿이 없으면 부팅을 멈추고 무엇을 할지 알린다', (nodeEnv) => {
        useEnv(nodeEnv, { JWT_SECRET: '', TOKEN_ENCRYPTION_KEY: '', API_KEY_PEPPER: '' });
        expect(() => getConfig()).toThrow(/JWT_SECRET[\s\S]*API_KEY_PEPPER[\s\S]*TOKEN_ENCRYPTION_KEY[\s\S]*NODE_ENV=development/);
    });

    it('NODE_ENV 가 없으면 운영으로 채우고, 오류 문구가 로컬 개발이면 development 를 적으라고 알린다', () => {
        expect(DEFAULT_CONFIG.nodeEnv).toBe('production');
        useEnv(undefined);
        expect(getConfig()).toMatchObject({ nodeEnv: 'production', blacklistFailMode: 'safe' });
        useEnv(undefined, { COOKIE_SECURE: 'false' });
        expect(() => getConfig()).toThrow(/COOKIE_SECURE[\s\S]*NODE_ENV=development/);
        expect(envSchema.safeParse({}).success).toBe(false);
    });

    it.each(RELAXED)('NODE_ENV=%s — 시크릿 없이도 읽는다(JWT 는 development 도 필요하다)', (nodeEnv) => {
        useEnv(nodeEnv, { TOKEN_ENCRYPTION_KEY: '', API_KEY_PEPPER: '', COOKIE_SECURE: 'false', CORS_ORIGINS: '*' });
        expect(getConfig()).toMatchObject({ nodeEnv, blacklistFailMode: 'open' });
    });
});

describe('env-validate — 운영 검사', () => {
    const config = (overrides: Partial<EnvConfig>): EnvConfig => ({
        ...DEFAULT_CONFIG, nodeEnv: 'staging', jwtSecret: SECRET, apiKeyPepper: 'p', llmApiKey: 'k', cookieSecure: true, corsOrigins: 'https://example.com', ...overrides,
    });

    it.each([
        ['평문 쿠키', { cookieSecure: false }, 'COOKIE_SECURE must be true'],
        ['pepper 없음', { apiKeyPepper: '' }, 'API_KEY_PEPPER is required'],
        ['CORS 와일드카드', { corsOrigins: 'https://example.com, *' }, 'CORS_ORIGINS must not contain a wildcard'],
    ])('staging 도 %s 이면 부팅을 멈춘다', (_name, overrides, message) => {
        expect(() => validateConfig(config(overrides))).toThrow(message);
        expect(() => validateConfig(config({ ...overrides, nodeEnv: 'development' }))).not.toThrow();
    });

    it('staging 도 기본 LLM 키를 경고한다', () => {
        validateConfig(config({ llmApiKey: 'sk-no-key' }));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('LLM_API_KEY'));
    });
});

it('블랙리스트 실패 모드 — 모르는 환경은 safe, 완화 환경은 open', () => {
    for (const nodeEnv of [undefined, '', 'staging', 'uat', 'production']) expect(resolveBlacklistFailMode(undefined, nodeEnv)).toBe('safe');
    for (const nodeEnv of RELAXED) expect(resolveBlacklistFailMode(undefined, nodeEnv)).toBe('open');
    expect(resolveBlacklistFailMode('open', 'staging')).toBe('open');
});

it('API 키 해시 — 모르는 환경에서는 공개된 개발용 pepper 로 대신하지 않는다', () => {
    jest.spyOn(require('../env') as typeof import('../env'), 'getConfig').mockReturnValue({ ...DEFAULT_CONFIG, nodeEnv: 'staging', apiKeyPepper: '' });
    expect(() => hashApiKey('omk_live_sk_x')).toThrow('API_KEY_PEPPER');
    jest.restoreAllMocks();
});

describe('API 문서 라우트', () => {
    const get = async (nodeEnv: string | undefined, path: string) => {
        useEnv(nodeEnv);
        const app = express();
        setupSwaggerRoutes(app);
        return (await request(app).get(path)).status;
    };

    it.each(UNKNOWN)('NODE_ENV=%s — 로그인 없이는 열지 않는다', async (nodeEnv) => {
        expect(await get(nodeEnv, '/api/openapi.json')).toBe(401);
        expect(await get(nodeEnv, '/api-docs')).toBe(401);
    });

    it.each(RELAXED)('NODE_ENV=%s — 로그인 없이 연다', async (nodeEnv) => {
        expect(await get(nodeEnv, '/api/openapi.json')).toBe(200);
        expect(await get(nodeEnv, '/api-docs')).toBe(200);
    });
});
