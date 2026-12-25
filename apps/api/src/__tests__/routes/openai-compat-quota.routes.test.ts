/**
 * openai-compat /chat/completions — 사용자 쿼터 오류는 500 이 아니라 OpenAI 형식 429·503 (Retry-After).
 * 쿼터 초과(QuotaExceededError)는 LLMClient 의 쿼터 예약에서 나와 processChat 밖으로 올라온다.
 * stream:true 는 헤더 전에 이미 소진된 한도를 검사해 429·503 으로 낸다(예약 없이 — 실제 예약은 LLMClient 한 번).
 * 503 은 설정 이름(QUOTA_FAIL_MODE)을 외부에 내지 않고 원문은 내부 로그에만 남긴다(REST errorHandler 도 같은 뜻의 공개 문구).
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { ChatRequestHandler } from '../../chat/request-handler';
import type { ClusterManager } from '../../cluster/manager';
import { QuotaExceededError } from '../../errors/quota-exceeded.error';
import { QuotaUnavailableError, QUOTA_UNAVAILABLE_PUBLIC_MESSAGES } from '../../errors/quota-unavailable.error';
import { errorHandler } from '../../utils/error-handler';
import { resetConfig } from '../../config/env';

jest.mock('../../chat/profile-resolver', () => ({
    ...jest.requireActual('../../chat/profile-resolver'),
    listAvailableModels: () => [{ id: 'test-model' }],
}));

// 세션 연속성 조회가 실제 pg pool 에 닿지 않도록 격리 (openai-compat-files 테스트와 동일)
jest.mock('../../data/repositories/oaicompat-session-repo', () => ({
    OpenAICompatSessionRepository: jest.fn().mockImplementation(() => ({
        findByKeyForUser: jest.fn().mockResolvedValue(undefined),
        findByKeyForAnon: jest.fn().mockResolvedValue(undefined),
        tagKey: jest.fn().mockResolvedValue(undefined),
    })),
}));

// 헤더 전 사전 검사 — 예약 없는 판정 함수만 바꿔 끼운다(판정 자체는 user-quota-assert-available 시험)
const mockAssertQuota = jest.fn(async (..._a: unknown[]): Promise<void> => undefined);
jest.mock('../../llm/user-quota', () => ({
    ...jest.requireActual('../../llm/user-quota'),
    assertUserQuotaAvailable: (...a: unknown[]) => mockAssertQuota(...a),
}));
// 외부 모델(BYOK) 요청 검증용 — 키가 등록된 것으로
jest.mock('../../data/repositories/external-keys-repo', () => ({
    ExternalKeysRepository: jest.fn().mockImplementation(() => ({ getByUserAndProvider: jest.fn().mockResolvedValue({ providerId: 'openrouter' }) })),
}));
// 쿼터 도우미의 내부 로그만 엿본다(원문은 로그에 남아야 한다)
const mockQuotaLog = jest.fn();
jest.mock('../../utils/logger', () => {
    const actual = jest.requireActual('../../utils/logger');
    return {
        ...actual,
        createLogger: (category: string) => {
            const l = actual.createLogger(category);
            return category === 'OpenAICompatQuota'
                ? { ...l, warn: (m: string, meta?: unknown) => { mockQuotaLog(m); l.warn(m, meta); } }
                : l;
        },
    };
});

import openaiCompatRouter, { setClusterManager } from '../../routes/openai-compat.routes';

/** userId 를 주면 그 사용자의 API 키로 들어온 요청(인증 사용자 — 쿼터 대상) */
const mkApp = (userId?: number) => {
    const app = express();
    app.use(express.json());
    if (userId !== undefined) {
        app.use((req: Request, _res: Response, next: NextFunction) => {
            (req as unknown as { apiKeyRecord: { user_id: number } }).apiKeyRecord = { user_id: userId };
            next();
        });
    }
    app.use('/api/v1', openaiCompatRouter);
    return app;
};

const send = (stream: boolean, opts: { userId?: number; model?: string } = {}) => request(mkApp(opts.userId))
    .post('/api/v1/chat/completions')
    .send({ model: opts.model ?? 'test-model', stream, messages: [{ role: 'user', content: '안녕' }] });

/** SSE 본문의 data 이벤트들 */
const sseEvents = (text: string): string[] =>
    text.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice('data: '.length));

describe('openai-compat 사용자 쿼터 오류', () => {
    let processChatSpy: jest.SpyInstance;

    beforeAll(() => {
        setClusterManager({} as unknown as ClusterManager);
    });

    afterEach(() => {
        processChatSpy.mockRestore();
    });

    const rejectWith = (error: Error) => {
        processChatSpy = jest.spyOn(ChatRequestHandler, 'processChat').mockRejectedValue(error);
    };

    it('토큰 한도 초과는 429 + Retry-After, OpenAI 형식 type·code', async () => {
        const err = new QuotaExceededError('hourly', 1200, 1000, 1800);
        rejectWith(err);
        const res = await send(false);
        expect(res.status).toBe(429);
        expect(res.headers['retry-after']).toBe(String(err.retryAfterSeconds));
        expect(res.body).toEqual({
            error: { message: err.message, type: 'tokens', code: 'rate_limit_exceeded', details: { reason: 'QUOTA_EXCEEDED', quotaType: 'hourly', used: 1200, limit: 1000, retryAfter: 1800 } },
        });
    });

    it('비용 예산 초과는 429 insufficient_quota · 문구의 단위는 토큰이 아니라 USD micros', async () => {
        rejectWith(new QuotaExceededError('cost_monthly', 2_000_000, 1_000_000, 1_000_000));
        const res = await send(false);
        expect(res.status).toBe(429);
        expect(res.body.error).toMatchObject({ type: 'insufficient_quota', code: 'insufficient_quota' });
        expect(res.body.error.message).toBe('API quota exceeded (cost_monthly): 2000000/1000000 USD micros used');
    });

    it('쿼터 저장소 장애(QUOTA_FAIL_MODE=closed)는 503 + Retry-After — 설정 이름은 외부에 내지 않고 내부 로그에만', async () => {
        const err = new QuotaUnavailableError(new Error('redis down'));
        rejectWith(err);
        mockQuotaLog.mockClear();
        const res = await send(false);
        expect(res.status).toBe(503);
        expect(res.headers['retry-after']).toBe(String(err.retryAfterSeconds));
        expect(res.body.error).toMatchObject({ type: 'server_error', code: 'quota_unavailable', details: { retryAfter: err.retryAfterSeconds } });
        expect(res.body.error.message).toBe(QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.en);
        expect(JSON.stringify(res.body)).not.toContain('QUOTA_FAIL_MODE');
        expect(mockQuotaLog).toHaveBeenCalledWith(expect.stringContaining('QUOTA_FAIL_MODE=closed'));
    });

    it('REST 글로벌 errorHandler 의 503 도 설정 이름 없는 공개 문구 — OpenAI 호환 본문(영문)과 같은 뜻의 한국어', () => {
        const err = new QuotaUnavailableError();
        const res = { set: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;
        errorHandler(err, { path: '/api/chat' } as Request, res, jest.fn());
        expect(res.status).toHaveBeenCalledWith(503);
        const body = (res.json as jest.Mock).mock.calls[0][0];
        expect(body.error.message).toBe(QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.ko);
        expect(JSON.stringify(body)).not.toContain('QUOTA_FAIL_MODE');
    });

    it('헤더 전 검사를 통과한 뒤 예약에서 생긴 초과는 200 + 오류 이벤트에 type·code', async () => {
        const err = new QuotaExceededError('weekly', 5000, 4000, 400_000);
        rejectWith(err);
        mockAssertQuota.mockClear();
        const res = await send(true, { userId: 7 });
        expect(mockAssertQuota).toHaveBeenCalledTimes(1);
        expect(res.status).toBe(200);
        const events = sseEvents(res.text);
        expect(events[events.length - 1]).toBe('[DONE]');
        // 이미 200 으로 나가 Retry-After 머리말이 없다 — 남은 초는 여기에만 있다
        expect(res.headers).not.toHaveProperty('retry-after');
        expect(JSON.parse(events[events.length - 2])).toEqual({
            error: { message: err.message, type: 'tokens', code: 'rate_limit_exceeded', details: { reason: 'QUOTA_EXCEEDED', quotaType: 'weekly', used: 5000, limit: 4000, retryAfter: 400_000 } },
        });
    });

    it('쿼터가 아닌 오류는 종전대로 500 · 스트리밍 오류 이벤트는 message 만', async () => {
        rejectWith(new Error('boom'));
        const res = await send(false);
        expect(res.status).toBe(500);
        expect(res.body.error).toEqual({ message: 'boom', type: 'invalid_request_error' });

        processChatSpy.mockRestore();
        rejectWith(new Error('boom'));
        const streamed = await send(true);
        const events = sseEvents(streamed.text);
        expect(JSON.parse(events[events.length - 2])).toEqual({ error: { message: 'boom' } });
    });
});

describe('openai-compat stream:true — 헤더 전 쿼터 검사', () => {
    let processChatSpy: jest.SpyInstance;
    const ORIGINAL_ACTION = process.env.QUOTA_EXCEEDED_ACTION;

    beforeAll(() => {
        setClusterManager({} as unknown as ClusterManager);
    });
    beforeEach(() => {
        mockAssertQuota.mockReset(); mockAssertQuota.mockResolvedValue(undefined);
        processChatSpy = jest.spyOn(ChatRequestHandler, 'processChat').mockResolvedValue({
            response: 'ok', sessionId: 's1', model: 'test-model',
        } as never);
    });
    afterEach(() => {
        processChatSpy.mockRestore();
        if (ORIGINAL_ACTION === undefined) delete process.env.QUOTA_EXCEEDED_ACTION; else process.env.QUOTA_EXCEEDED_ACTION = ORIGINAL_ACTION;
        resetConfig();
    });

    it('이미 소진된 한도는 SSE 헤더 없이 429 + Retry-After, 파이프라인(예약)을 타지 않는다', async () => {
        const err = new QuotaExceededError('weekly', 5000, 4000, 400_000);
        mockAssertQuota.mockRejectedValue(err);
        const res = await send(true, { userId: 7 });
        expect(res.status).toBe(429);
        expect(res.headers['content-type']).toMatch(/application\/json/);
        expect(res.headers['retry-after']).toBe('400000');
        expect(res.body).toEqual({ error: { message: err.message, type: 'tokens', code: 'rate_limit_exceeded', details: expect.objectContaining({ reason: 'QUOTA_EXCEEDED', retryAfter: 400_000 }) } });
        expect(mockAssertQuota).toHaveBeenCalledWith('7', expect.any(Number));
        expect(processChatSpy).not.toHaveBeenCalled();
    });

    it('저장소 장애(closed)는 헤더 전에 503, 공개 문구', async () => {
        mockAssertQuota.mockRejectedValue(new QuotaUnavailableError());
        const res = await send(true, { userId: 7 });
        expect(res.status).toBe(503);
        expect(res.body.error.code).toBe('quota_unavailable');
        expect(JSON.stringify(res.body)).not.toContain('QUOTA_FAIL_MODE');
        expect(processChatSpy).not.toHaveBeenCalled();
    });

    it('한도가 남아 있으면 검사만 하고 종전처럼 스트리밍한다 (예약은 파이프라인의 LLMClient 한 번)', async () => {
        const res = await send(true, { userId: 7 });
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/event-stream/);
        expect(mockAssertQuota).toHaveBeenCalledTimes(1);
        expect(processChatSpy).toHaveBeenCalledTimes(1);
    });

    it('검사하지 않는 경우 — 비인증 · 외부 BYOK 모델 · 강등(degrade) · 비스트리밍', async () => {
        await send(true);                                               // 비인증
        await send(true, { userId: 7, model: 'openrouter:some/model' }); // 외부(쿼터 면제)
        process.env.QUOTA_EXCEEDED_ACTION = 'degrade'; resetConfig();
        await send(true, { userId: 7 });                                // 대체 모델이 답할 수 있다
        delete process.env.QUOTA_EXCEEDED_ACTION; resetConfig();
        await send(false, { userId: 7 });                               // 비스트리밍은 종전대로 processChat 의 오류로 429
        expect(mockAssertQuota).not.toHaveBeenCalled();
        expect(processChatSpy).toHaveBeenCalledTimes(4);
    });
});
