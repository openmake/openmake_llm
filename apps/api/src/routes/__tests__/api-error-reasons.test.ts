/** 오류 응답의 까닭 코드 — 글 · 상태 · error.code 는 그대로이고 details 만 더해진다 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import * as fs from 'fs';
import * as path from 'path';
import { z } from 'zod';
import type { ApiErrorReason } from '@openmake/shared-types';

jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) }), API_KEY_LIMITS: { windowMs: 60_000, rpm: 1, tpm: 10 } }));

import { SWAGGER_API_ERROR_REASONS } from '../../swagger/api-error-reasons';
import { because, conflict, forbidden, notFound, rateLimited, unauthorized } from '../../utils/api-response';
import { AuthorizationError, errorHandler } from '../../utils/error-handler';
import { QuotaExceededError } from '../../errors/quota-exceeded.error';
import { assertCanAccess } from '../../security/authorize';
import { createAdvancedRateLimiter } from '../../middlewares/rate-limiters';
import { apiKeyRateLimiter, apiKeyTPMLimiter } from '../../middlewares/api-key-limiter';
import { recordTokenUsage } from '../../middlewares/rate-limit-headers';
import { chatRateLimiter } from '../../middlewares/chat-rate-limiter';
import { retryAfterOf } from '../../middlewares/retry-after';
import { validate } from '../../middlewares/validation';

const REASONS: Record<ApiErrorReason, true> = {
    EMAIL_PASSWORD_REQUIRED: true, EMAIL_INVALID: true, EMAIL_ALREADY_REGISTERED: true, PASSWORD_POLICY: true, GUARDIAN_EMAIL_REQUIRED: true, MINIMUM_AGE_REQUIRED: true,
    REGISTRATION_FAILED: true, INVALID_CREDENTIALS: true, PASSWORDS_REQUIRED: true, CURRENT_PASSWORD_INCORRECT: true,
    API_KEY_INVALID: true, API_KEY_EXPIRED: true, API_KEY_INACTIVE: true, ACCOUNT_DISABLED: true, API_KEY_SCOPE_REQUIRED: true,
    TASK_ALREADY_COMPLETED: true, TASK_NOT_RESUMABLE: true, LOCAL_EXECUTOR_DISABLED: true, LOCAL_DEVICE_NOT_CONNECTED: true,
    AUTH_REQUIRED: true, ACCESS_DENIED: true, INVALID_FIELDS: true, APPROVAL_NOT_FOUND: true, ORGANIZATION_NOT_FOUND: true,
    TASK_ALREADY_RUNNING: true, TASK_INSTRUCTIONS_FULL: true, RESEARCH_SESSION_NOT_FOUND: true, RESEARCH_ALREADY_RUNNING: true,
    TOO_MANY_REQUESTS: true, DAILY_CHAT_LIMIT: true, SKILL_MONTHLY_LIMIT: true, QUOTA_EXCEEDED: true, API_KEY_LIMIT: true, LIVE_VIEW_LIMIT: true,
};

const serve = (...handlers: express.RequestHandler[]) => express().use(express.json()).use(...handlers, (_req: Request, res: Response) => { res.json({ ok: true }); }).use(errorHandler);
const thrower = (error: () => never) => (_req: Request, _res: Response, _next: NextFunction) => error();

it('계약 문서의 목록이 공용 타입의 코드와 같다', () => {
    expect(Object.keys(SWAGGER_API_ERROR_REASONS).sort()).toEqual(Object.keys(REASONS).sort());
});

it('내보낸 계약에서 코드의 목록과 남은 초의 형을 읽을 수 있고, 모르는 코드나 다른 모양의 details 도 막지 않는다', () => {
    const contract = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../../packages/api-contracts/openapi.v1.json'), 'utf8'));
    const { ApiErrorReasonDetails, ApiFailure } = contract.components.schemas;
    expect([...ApiErrorReasonDetails.properties.reason.enum].sort()).toEqual(Object.keys(REASONS).sort());
    expect(ApiErrorReasonDetails.properties.retryAfter).toMatchObject({ type: 'integer', minimum: 0 });
    expect(ApiFailure.properties.error.properties.details.anyOf).toEqual([{ $ref: '#/components/schemas/ApiErrorReasonDetails' }, {}]);
});

describe('되풀이 문장 — 어느 자리에서 쓰든 코드가 함께 간다', () => {
    const SRC = path.join(__dirname, '../..');
    const lines = fs.readdirSync(SRC, { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.ts') && !f.includes('__tests__') && !f.endsWith('.test.ts') && !f.startsWith('swagger'))
        .flatMap((f) => fs.readFileSync(path.join(SRC, f), 'utf8').split('\n').map((line, i) => ({ at: `${f}:${i + 1}`, line })));

    /** 이 문장으로 시작하는 문자열이 있는 줄인가 — 따옴표 셋을 모두 본다. 주석은 빼고 */
    const opens = (line: string, sentence: string) => ["'", '"', '`'].some((q) => line.includes(q + sentence)) && !/^\s*(\*|\/\*|\/\/)/.test(line);

    it('훑는 도구 자체 — 따옴표를 바꿔 적어도 찾고, 주석은 지나친다', () => {
        for (const line of ["f('조직을 x')", 'f("조직을 x")', 'f(`조직을 x`)']) expect(opens(line, '조직을')).toBe(true);
        for (const line of [" * '조직을 x'", "// '조직을 x'", "f('이 조직을 x')"]) expect(opens(line, '조직을')).toBe(false);
    });

    it.each<[string, ApiErrorReason, number]>([
        ['인증이 필요합니다', 'AUTH_REQUIRED', 5],
        ['대기 중인 승인 요청을 찾을 수 없습니다', 'APPROVAL_NOT_FOUND', 9],
        ['조직을 찾을 수 없습니다', 'ORGANIZATION_NOT_FOUND', 8],
        ['이미 실행 중(또는 대기', 'TASK_ALREADY_RUNNING', 6],
        ['리서치 세션을 찾을 수 없습니다', 'RESEARCH_SESSION_NOT_FOUND', 7],
        ['이미 실행 중인 리서치', 'RESEARCH_ALREADY_RUNNING', 1],
        ['이미 완료된 작업입니다', 'TASK_ALREADY_COMPLETED', 2],
        ['이어할 체크포인트가 없는', 'TASK_NOT_RESUMABLE', 1],
    ])('%s…', (sentence, reason, atLeast) => {
        const used = lines.filter(({ line }) => opens(line, sentence));
        expect(used.length).toBeGreaterThanOrEqual(atLeast);
        expect(used.filter(({ line }) => !line.includes(`because('${reason}')`)).map(({ at }) => at)).toEqual([]);
    });

    it('로컬 실행의 거절 — REST 로 나가는 자리에는 코드가 있다(브리지 소켓은 프레임의 code 로 준다)', () => {
        const refusals = lines.filter(({ line }) => line.includes('badRequest(') && /LOCAL_EXECUTOR_ENABLED\)|로컬 디바이스가 (?:없습니다|연결되어)/.test(line));
        expect(refusals.length).toBeGreaterThanOrEqual(7);
        expect(refusals.filter(({ line }) => !/because\('LOCAL_(?:EXECUTOR_DISABLED|DEVICE_NOT_CONNECTED)'\)/.test(line)).map(({ at }) => at)).toEqual([]);
    });

    it("권한 없음 — 기본 문구를 손으로 적은 자리가 없다(도우미가 코드를 붙인다)", () => {
        expect(lines.filter(({ line }) => /(?:forbidden|AuthorizationError)\((['"`])권한이 없습니다\1\)/.test(line)).map(({ at }) => at)).toEqual([]);
    });
});

describe('응답 도우미', () => {
    it('문구를 주지 않으면 로그인 필요 · 권한 없음의 코드가 붙는다', () => {
        expect(unauthorized().error).toEqual({ code: 'UNAUTHORIZED', message: '인증이 필요합니다', details: { reason: 'AUTH_REQUIRED' } });
        expect(forbidden().error).toEqual({ code: 'FORBIDDEN', message: '권한이 없습니다', details: { reason: 'ACCESS_DENIED' } });
    });

    it('제 문구를 준 자리에는 짐작한 코드를 붙이지 않는다', () => {
        for (const body of [unauthorized('토큰이 만료되었습니다'), forbidden('관리자만'), notFound('메모리'), conflict('겹침'), rateLimited()]) expect(body.error).not.toHaveProperty('details');
    });

    it('까닭을 주면 그대로 싣는다', () => {
        expect(notFound('조직을 찾을 수 없습니다.', because('ORGANIZATION_NOT_FOUND')).error).toEqual({ code: 'NOT_FOUND', message: '조직을 찾을 수 없습니다.', details: { reason: 'ORGANIZATION_NOT_FOUND' } });
    });
});

describe('던진 오류', () => {
    it('권한 없음 — 기본 문구와 자원 접근 판정에 코드가 붙고, 제 문구에는 붙지 않는다', async () => {
        const plain = await request(serve(thrower(() => { throw new AuthorizationError(); }))).get('/');
        expect([plain.status, plain.body.error]).toEqual([403, { code: 'AUTHORIZATION_ERROR', message: '권한이 없습니다', details: { reason: 'ACCESS_DENIED' } }]);
        const denied = await request(serve((_req, _res, next) => { assertCanAccess('agent_task', 'read', { ownerId: '1' }, { userId: '2', role: 'user' }); next(); })).get('/');
        expect([denied.status, denied.body.error]).toEqual([403, { code: 'AUTHORIZATION_ERROR', message: '접근 권한이 없습니다', details: { reason: 'ACCESS_DENIED' } }]);
        const own = await request(serve(thrower(() => { throw new AuthorizationError('이 승인에 대한 권한이 없습니다'); }))).get('/');
        expect(own.body.error).toEqual({ code: 'AUTHORIZATION_ERROR', message: '이 승인에 대한 권한이 없습니다' });
    });

    it('한도 초과 — 전부터 있던 값은 그대로이고 코드가 더해진다', async () => {
        const res = await request(serve(thrower(() => { throw new QuotaExceededError('hourly', 10, 10, 90); }))).get('/');
        expect(res.status).toBe(429);
        expect(res.body.error.details).toMatchObject({ reason: 'QUOTA_EXCEEDED', quotaType: 'hourly', used: 10, limit: 10, retryAfter: 90 });
    });
});

describe('입력 검증', () => {
    const app = serve(validate(z.object({ email: z.string().email('유효한 이메일 주소를 입력하세요'), password: z.string().min(8, '새 비밀번호는 8자 이상이어야 합니다'), rows: z.array(z.number()).optional() })));

    it('어느 값이 어떻게 틀렸는지 — 받은 값은 싣지 않는다', async () => {
        const res = await request(app).post('/').send({ email: 'name', password: 'short-1' });
        expect(res.status).toBe(400);
        expect(res.body.error).toEqual({
            code: 'BAD_REQUEST', message: 'email: 유효한 이메일 주소를 입력하세요; password: 새 비밀번호는 8자 이상이어야 합니다',
            details: { reason: 'INVALID_FIELDS', fields: [{ field: 'email', issue: 'invalid_format' }, { field: 'password', issue: 'too_small', minimum: 8 }] },
        });
        expect(JSON.stringify(res.body)).not.toContain('short-1');
    });

    it('틀린 값이 많아도 앞의 스무 개만 싣는다', async () => {
        const res = await request(app).post('/').send({ email: 'name@example.com', password: 'long-enough', rows: Array(50).fill('x') });
        expect(res.body.error.details.fields).toHaveLength(20);
        expect(res.body.error.details.fields[1].field).toBe('rows.1');
    });
});

describe('429', () => {
    /** 시계를 그 시각으로 두고 한 번 부른다 */
    const at = async (now: number, app: express.Express) => {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
        try { return await request(app).get('/'); } finally { clock.mockRestore(); }
    };

    it('공용 리미터 — 헤더와 같은 남은 초', async () => {
        const app = serve(createAdvancedRateLimiter({ name: 'reason-test', windowMs: 60_000, ipLimit: 1, message: '요청이 너무 많습니다.' }, async () => null));
        expect((await request(app).get('/')).status).toBe(200);
        const res = await request(app).get('/');
        expect(res.status).toBe(429);
        const retryAfter = Number(res.headers['retry-after']);
        expect(retryAfter).toBeGreaterThan(0);
        expect(res.body.error).toEqual({ code: 'RATE_LIMITED', message: '요청이 너무 많습니다.', details: { reason: 'TOO_MANY_REQUESTS', retryAfter } });
    });

    it('API 키의 요청 수 — 본문의 두 값이 헤더의 남은 초와 같다', async () => {
        const app = serve((req, _res, next) => { Object.assign(req, { apiKeyId: 'k1' }); next(); }, apiKeyRateLimiter);
        await request(app).get('/');
        // 창이 절반쯤 지난 뒤 — 창 전체(60초)가 아니라 남은 초를 말한다
        const res = await at(Date.now() + 25_000, app);
        expect(res.status).toBe(429);
        const retryAfter = Number(res.headers['retry-after']);
        expect(retryAfter).toBeGreaterThan(30);
        expect(retryAfter).toBeLessThanOrEqual(35);
        expect(res.body.error.details).toEqual({ reason: 'TOO_MANY_REQUESTS', retryAfter, retry_after_seconds: retryAfter, documentation_url: '/developer#rate-limits' });
    });

    it('API 키의 토큰 수 — 창이 넘어갈 때까지 남은 초를 헤더와 본문에 같이 싣는다', async () => {
        const start = Date.now();
        recordTokenUsage('k-tpm', 10);
        const app = serve((req, _res, next) => { Object.assign(req, { apiKeyId: 'k-tpm', apiKeyRecord: {} }); next(); }, apiKeyTPMLimiter);
        const res = await at(start + 45_000, app);
        expect(res.status).toBe(429);
        const retryAfter = Number(res.headers['retry-after']);
        expect([15, 16]).toContain(retryAfter);
        expect(res.body.error.details).toMatchObject({ reason: 'TOO_MANY_REQUESTS', retryAfter, retry_after_seconds: retryAfter, limit: 10 });
    });

    it('하루 채팅 한도 — 없던 error.code 가 생기고 전부터 있던 값은 그대로', async () => {
        const app = serve((req, _res, next) => { Object.assign(req, { user: { id: 'reason-user', role: 'user' } }); next(); }, chatRateLimiter);
        let res = await request(app).get('/');
        for (let i = 0; i < 2_000 && res.status === 200; i++) res = await request(app).get('/');
        expect(res.status).toBe(429);
        const { limit, retryAfterSeconds } = res.body.error;
        expect(retryAfterSeconds).toBeGreaterThan(0);
        expect(res.body.error).toEqual({ code: 'RATE_LIMITED', message: '일일 채팅 제한을 초과했습니다', limit, retryAfterSeconds, details: { reason: 'DAILY_CHAT_LIMIT', limit, retryAfter: retryAfterSeconds } });
    });

    it('라이브러리 리미터의 남은 초 — 헤더를 그대로 읽고, 헤더가 없으면 지어내지 않는다', () => {
        const read = (header?: string | number) => retryAfterOf({ getHeader: () => header });
        expect([read('12'), read(0), read('0')]).toEqual([{ retryAfter: 12 }, { retryAfter: 0 }, { retryAfter: 0 }]);
        expect([read(undefined), read(''), read('Wed, 21 Oct 2026 07:28:00 GMT')]).toEqual([{}, {}, {}]);
    });
});
