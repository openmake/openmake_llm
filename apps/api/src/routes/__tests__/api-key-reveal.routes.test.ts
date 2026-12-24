/**
 * POST /api/api-keys/:id/reveal — 발급한 키 값 다시 확인.
 * 라우터·재인증·암호화·레이트리밋은 실물이고 DB·감사·로거만 대역이다. 제한은 사용자 단위라 시험마다 새 사용자를 쓴다.
 */
process.env.TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);

const logged: unknown[] = [];
jest.mock('../../utils/logger', () => {
    const record = (...args: unknown[]) => { logged.push(args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : a))); };
    const logger = { info: record, warn: record, error: record, debug: record };
    return { ...jest.requireActual('../../utils/logger'), createLogger: () => logger, logger };
});

interface FakeRow {
    id: string; user_id: string; key_hash: string; encrypted_key: string | null; key_prefix: string; last_4: string; name: string;
    scopes: string[]; allowed_models: string[]; is_active: boolean; expires_at?: string; created_at: string; updated_at: string;
    total_requests: number; total_tokens: number;
}
const rows = new Map<string, FakeRow>();
const passwordHashes = new Map<string, string>();
/** 감사 기록으로 비밀번호가 확인되는 사용자(hasKnownPassword — 조건은 user-password-check.db.test 가 본다) */
const knownPasswordUsers = new Set<string>();
const entity = ({ encrypted_key, ...row }: FakeRow) => ({ ...row, has_encrypted_key: !!encrypted_key });
const db = {
    countUserApiKeys: async () => 0,
    createApiKey: async (p: { id: string; userId: string; keyHash: string; encryptedKey: string | null; keyPrefix: string; last4: string; name: string; scopes: string[] }) => {
        const row: FakeRow = {
            id: p.id, user_id: p.userId, key_hash: p.keyHash, encrypted_key: p.encryptedKey, key_prefix: p.keyPrefix, last_4: p.last4, name: p.name,
            scopes: p.scopes, allowed_models: ['*'], is_active: true, created_at: '', updated_at: '', total_requests: 0, total_tokens: 0,
        };
        rows.set(p.id, row);
        return entity(row);
    },
    getApiKeyById: async (id: string) => { const row = rows.get(id); return row && entity(row); },
    updateApiKey: async (id: string, u: { name?: string; scopes?: string[] }) => entity(Object.assign(rows.get(id)!, JSON.parse(JSON.stringify({ name: u.name, scopes: u.scopes })))),
    rotateApiKey: async (id: string, keyHash: string, last4: string, encryptedKey: string | null) => {
        const row = Object.assign(rows.get(id)!, { key_hash: keyHash, last_4: last4, encrypted_key: encryptedKey });
        return entity(row);
    },
    getRevealableApiKeySecret: jest.fn(async (id: string, userId: string) => {
        const row = rows.get(id);
        return row && row.user_id === userId && row.encrypted_key ? { encrypted_key: row.encrypted_key, key_hash: row.key_hash } : undefined;
    }),
};
jest.mock('../../data/models/unified-database', () => ({
    ...jest.requireActual('../../data/models/unified-database'),
    getUnifiedDatabase: () => db,
    getPool: () => ({
        query: async (sql: string, [id]: string[]) => {
            if (sql.includes('audit_logs')) return { rows: [{ known: knownPasswordUsers.has(id) }] };
            return { rows: passwordHashes.has(id) ? [{ password_hash: passwordHashes.get(id) }] : [] };
        },
    }),
}));
jest.mock('../../data/models/token-blacklist', () => ({
    getTokenBlacklist: () => ({ has: async () => false, getReason: async () => null, add: async () => undefined }),
}));
jest.mock('../../data/user-manager', () => ({
    ...jest.requireActual('../../data/user-manager'),
    getUserManager: () => ({ getUserById: async (id: string) => ({ id, email: 'name@example.com', role: 'user', is_active: true }) }),
}));
const logAudit = jest.fn(async (_input: Record<string, unknown>) => undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));

import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { generateToken } from '../../auth/auth-core';
import { RL_API_KEY_REVEAL, REAUTH } from '../../config/rate-limits';
import { AUTH_COOKIES, STORAGE_POLICY } from '../../config/security';
import type { PublicUser } from '../../data/user-manager';
import { getApiKeyService } from '../../services/ApiKeyService';
import { getKeyValueStore } from '../../storage';
import { errorHandler } from '../../utils/error-handler';
import apiKeysRouter from '../api-keys.routes';

const PASSWORD = 'Correct-Horse-9!';
const WRONG = 'Wrong-Horse-9!';
let passwordHash: string;

const app = express();
app.use(express.json(), cookieParser());
// v1 마운트 흉내 — requireApiKey 가 통과시킨 요청
app.use('/v1/api-keys', (req, _res, next) => { req.authMethod = 'api-key'; next(); }, apiKeysRouter);
app.use('/api/api-keys', apiKeysRouter);
app.use(errorHandler);

const user = (id: string): PublicUser => ({ id, email: 'name@example.com', role: 'user', is_active: true, created_at: '' });

async function issue(): Promise<{ userId: string; keyId: string; plainKey: string }> {
    const userId = randomUUID();
    passwordHashes.set(userId, passwordHash);
    const { plainKey, apiKey } = await getApiKeyService().createKey({ userId, name: 'test', scopes: ['*'] });
    return { userId, keyId: apiKey.id, plainKey };
}

function reveal(userId: string, keyId: string, body: object = { password: PASSWORD }, token = generateToken(user(userId))) {
    return request(app).post(`/api/api-keys/${keyId}/reveal`).set('Cookie', `${AUTH_COOKIES.ACCESS}=${token}`).send(body);
}

beforeAll(async () => { passwordHash = await bcrypt.hash(PASSWORD, 4); });
beforeEach(() => { logged.length = 0; logAudit.mockClear(); });

describe('POST /api-keys/:id/reveal', () => {
    test('비밀번호가 맞으면 원문을 내주고 저장 금지 헤더와 감사 기록을 남긴다', async () => {
        const { userId, keyId, plainKey } = await issue();
        logAudit.mockClear();
        const res = await reveal(userId, keyId);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ key: plainKey });
        expect(res.headers['cache-control']).toBe('no-store');
        expect(logAudit).toHaveBeenCalledTimes(1);
        expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'api_key.reveal', userId, resourceId: keyId, details: { method: 'password' }, ipAddress: expect.any(String),
        }));
    });

    test('저장하는 값은 원문이 아니고, 목록용 정보에는 암호문이 실리지 않는다', async () => {
        const { userId, keyId, plainKey } = await issue();
        const stored = rows.get(keyId)!.encrypted_key!;
        expect(stored).toMatch(/^v1:/);
        expect(stored).not.toContain(plainKey);
        const listed = await getApiKeyService().getKey(keyId, userId);
        expect(listed?.revealable).toBe(true);
        expect(JSON.stringify(listed)).not.toContain(stored);
    });

    test('소유자가 아니면 403 — 맞는 비밀번호를 보내도', async () => {
        const { keyId } = await issue();
        const other = await issue();
        const res = await reveal(other.userId, keyId);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
    });

    test('없는 키는 404, 로그인하지 않으면 401', async () => {
        const { userId, keyId } = await issue();
        expect((await reveal(userId, randomUUID())).status).toBe(404);
        const anonymous = await request(app).post(`/api/api-keys/${keyId}/reveal`).send({ password: PASSWORD });
        expect(anonymous.status).toBe(401);
        expect(anonymous.headers['cache-control']).toBe('no-store');
    });

    test('API 키가 실린 요청은 로그인 세션이 함께 있어도 거절한다', async () => {
        const { userId, keyId, plainKey } = await issue();
        const cookie = `${AUTH_COOKIES.ACCESS}=${generateToken(user(userId))}`;
        const attempts = [
            request(app).post(`/api/api-keys/${keyId}/reveal`).set('X-API-Key', plainKey),
            request(app).post(`/api/api-keys/${keyId}/reveal`).set('Cookie', cookie).set('X-API-Key', plainKey),
            request(app).post(`/api/api-keys/${keyId}/reveal`).set('Cookie', cookie).set('Authorization', `Bearer ${plainKey}`),
            request(app).post(`/v1/api-keys/${keyId}/reveal`).set('Cookie', cookie),
        ];
        for (const attempt of attempts) {
            const res = await attempt.send({ password: PASSWORD });
            expect(res.status).toBe(403);
            expect(res.body.error.code).toBe('SESSION_REQUIRED');
        }
    });

    test('비밀번호가 틀리면 401 이 아니라 403 — 클라이언트의 자동 갱신·재전송을 부르지 않는다', async () => {
        const { userId, keyId } = await issue();
        const res = await reveal(userId, keyId, { password: WRONG });
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('REAUTH_FAILED');
    });

    test('비밀번호도 방금 한 OAuth 로그인도 없으면 본인 확인을 요구한다', async () => {
        const { userId, keyId } = await issue();
        const res = await reveal(userId, keyId, {});
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('REAUTH_REQUIRED');
    });

    test('방금 OAuth 로 로그인한 세션은 비밀번호 없이 확인하고, 창이 지나면 거절한다', async () => {
        const { userId, keyId, plainKey } = await issue();
        const token = generateToken(user(userId), undefined, { oauthLogin: true });
        const res = await reveal(userId, keyId, {}, token);
        expect(res.body.data).toEqual({ key: plainKey });
        expect(logAudit).toHaveBeenLastCalledWith(expect.objectContaining({ details: { method: 'recent_oauth_login' } }));

        const now = Date.now();
        const clock = jest.spyOn(Date, 'now').mockReturnValue(now - REAUTH.OAUTH_LOGIN_WINDOW_MS - 2000);
        const stale = generateToken(user(userId), undefined, { oauthLogin: true });
        clock.mockRestore();
        expect((await reveal(userId, keyId, {}, stale)).body.error.code).toBe('REAUTH_REQUIRED');
    });

    test('비밀번호가 있는 계정은 방금 OAuth 로 로그인했어도 비밀번호를 요구한다', async () => {
        const { userId, keyId, plainKey } = await issue();
        knownPasswordUsers.add(userId);
        const token = generateToken(user(userId), undefined, { oauthLogin: true });
        const res = await reveal(userId, keyId, {}, token);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('PASSWORD_REQUIRED');
        expect((await reveal(userId, keyId, { password: PASSWORD }, token)).body.data).toEqual({ key: plainKey });
    });

    test('방금 OAuth 로 로그인했어도 틀린 비밀번호를 보내면 거절한다', async () => {
        const { userId, keyId } = await issue();
        const res = await reveal(userId, keyId, { password: WRONG }, generateToken(user(userId), undefined, { oauthLogin: true }));
        expect(res.body.error.code).toBe('REAUTH_FAILED');
    });

    test.each([
        ['원문이 없는 옛 키', { encrypted_key: null }, 'KEY_NOT_REVEALABLE'],
        ['비활성 키', { is_active: false }, 'KEY_INACTIVE'],
        ['만료된 키', { expires_at: '2020-01-01T00:00:00.000Z' }, 'KEY_EXPIRED'],
        ['암호문이 지금 키와 다름(옛 코드가 재발급)', { key_hash: 'other' }, 'KEY_NOT_REVEALABLE'],
        ['복호화할 수 없는 암호문', { encrypted_key: `v1:${'00'.repeat(12)}:00:${'00'.repeat(16)}` }, 'KEY_NOT_REVEALABLE'],
    ])('%s 는 409', async (_name, patch, code) => {
        const { userId, keyId } = await issue();
        Object.assign(rows.get(keyId)!, patch);
        const res = await reveal(userId, keyId);
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe(code);
    });

    test('확인하는 사이 키가 비활성화되면 내주지 않는다', async () => {
        const { userId, keyId } = await issue();
        db.getRevealableApiKeySecret.mockResolvedValueOnce(undefined);
        expect((await reveal(userId, keyId)).body.error.code).toBe('KEY_NOT_REVEALABLE');
    });

    test('재발급하면 새 값을 내준다', async () => {
        const { userId, keyId, plainKey } = await issue();
        const rotated = await getApiKeyService().rotateKey(keyId, userId);
        expect(rotated!.plainKey).not.toBe(plainKey);
        expect((await reveal(userId, keyId)).body.data).toEqual({ key: rotated!.plainKey });
    });

    test('감사 기록이 실패하면 값을 내주지 않는다', async () => {
        const { userId, keyId, plainKey } = await issue();
        logAudit.mockRejectedValueOnce(new Error('audit down'));
        const res = await reveal(userId, keyId);
        expect(res.status).toBe(500);
        expect(res.text).not.toContain(plainKey);
    });

    test('사용자당 요청 한도를 넘으면 429', async () => {
        const { userId, keyId } = await issue();
        for (let i = 0; i < RL_API_KEY_REVEAL.userLimit; i++) expect((await reveal(userId, keyId)).status).toBe(200);
        const res = await reveal(userId, keyId);
        expect(res.status).toBe(429);
        expect(res.headers['cache-control']).toBe('no-store');
    });

    test('실패 횟수를 넘기면 맞는 비밀번호도 거절한다', async () => {
        const { userId, keyId } = await issue();
        await getKeyValueStore().set(`${STORAGE_POLICY.KEY_PREFIX}reauth-fail:${userId}`, REAUTH.MAX_FAILURES - 1);
        expect((await reveal(userId, keyId, { password: WRONG })).body.error.code).toBe('REAUTH_FAILED');
        const res = await reveal(userId, keyId);
        expect(res.status).toBe(429);
        expect(res.body.error.code).toBe('REAUTH_LOCKED');
    });

    test('맞는 비밀번호는 실패 횟수를 지운다', async () => {
        const { userId, keyId } = await issue();
        await reveal(userId, keyId, { password: WRONG });
        await reveal(userId, keyId);
        expect(await getKeyValueStore().get(`${STORAGE_POLICY.KEY_PREFIX}reauth-fail:${userId}`)).toBeNull();
    });

    test('로그·감사 기록·오류 응답에 원문과 비밀번호가 없다', async () => {
        const { userId, keyId, plainKey } = await issue();
        const wrong = await reveal(userId, keyId, { password: WRONG });
        await reveal(userId, keyId);
        logAudit.mockRejectedValueOnce(new Error('audit down'));
        const failed = await reveal(userId, keyId);
        const traces = JSON.stringify([logged, logAudit.mock.calls, wrong.body, failed.body]);
        expect(logged.length).toBeGreaterThan(0);
        for (const secret of [plainKey, PASSWORD, WRONG]) expect(traces).not.toContain(secret);
    });
});

describe('빈 스코프 목록은 받지 않는다 — 저장되면 어디에도 닿지 못하는 키가 된다', () => {
    test.each(['발급', '수정'])('%s', async (kind) => {
        const { userId, keyId } = await issue();
        const send = (scopes: string[]) => (kind === '발급' ? request(app).post('/api/api-keys').send({ name: 'k', scopes }) : request(app).patch(`/api/api-keys/${keyId}`).send({ scopes }))
            .set('Cookie', `${AUTH_COOKIES.ACCESS}=${generateToken(user(userId))}`);
        expect((await send([])).status).toBe(400);
        expect((await send(['chat'])).status).not.toBe(400);
    });
});

describe('스코프를 생략한 발급은 거절한다 — 빠뜨린 요청에 전체 권한 키를 주지 않는다', () => {
    const create = (userId: string, body: Record<string, unknown>) => request(app).post('/api/api-keys')
        .set('Cookie', `${AUTH_COOKIES.ACCESS}=${generateToken(user(userId))}`).send(body);

    test.each([['생략', {}], ['null', { scopes: null }]])('%s — 400 이고 키를 만들지 않는다', async (_name, scopes) => {
        const { userId } = await issue();
        const before = rows.size;
        const res = await create(userId, { name: 'k', ...scopes });
        expect(res.status).toBe(400);
        expect(rows.size).toBe(before);
    });

    test('생략하면 고를 수 있는 값과 전체 권한을 적는 법을 알려 준다', async () => {
        const { userId } = await issue();
        expect(JSON.stringify((await create(userId, { name: 'k' })).body)).toContain('전체 권한은 [\\"*\\"]');
    });

    test.each([[['*']], [['chat']]])('%j 를 적으면 그대로 발급한다', async (scopes) => {
        const { userId } = await issue();
        const res = await create(userId, { name: 'k', scopes });
        expect(res.status).toBe(201);
        expect(res.body.data.api_key.scopes).toEqual(scopes);
    });

    test('수정은 스코프 없이도 된다 — 이름만 바꿔도 스코프는 그대로다', async () => {
        const { userId, keyId } = await issue();
        const res = await request(app).patch(`/api/api-keys/${keyId}`).set('Cookie', `${AUTH_COOKIES.ACCESS}=${generateToken(user(userId))}`).send({ name: 'renamed' });
        expect(res.status).toBe(200);
        expect(res.body.data.api_key).toMatchObject({ name: 'renamed', scopes: ['*'] });
    });
});
