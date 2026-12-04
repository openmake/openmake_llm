/**
 * openai-compat /chat/completions — 사용자 쿼터 오류는 500 이 아니라 OpenAI 형식 429·503 (Retry-After).
 * 쿼터 초과(QuotaExceededError)는 LLMClient 의 쿼터 예약에서 나와 processChat 밖으로 올라온다.
 */
import express from 'express';
import request from 'supertest';
import { ChatRequestHandler } from '../../chat/request-handler';
import type { ClusterManager } from '../../cluster/manager';
import { QuotaExceededError } from '../../errors/quota-exceeded.error';
import { QuotaUnavailableError } from '../../errors/quota-unavailable.error';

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

import openaiCompatRouter, { setClusterManager } from '../../routes/openai-compat.routes';

const mkApp = () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', openaiCompatRouter);
    return app;
};

const send = (stream: boolean) => request(mkApp())
    .post('/api/v1/chat/completions')
    .send({ model: 'test-model', stream, messages: [{ role: 'user', content: '안녕' }] });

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
            error: { message: err.message, type: 'tokens', code: 'rate_limit_exceeded' },
        });
    });

    it('비용 예산 초과는 429 insufficient_quota · 문구의 단위는 토큰이 아니라 USD micros', async () => {
        rejectWith(new QuotaExceededError('cost_monthly', 2_000_000, 1_000_000, 1_000_000));
        const res = await send(false);
        expect(res.status).toBe(429);
        expect(res.body.error).toMatchObject({ type: 'insufficient_quota', code: 'insufficient_quota' });
        expect(res.body.error.message).toBe('API quota exceeded (cost_monthly): 2000000/1000000 USD micros used');
    });

    it('쿼터 저장소 장애(QUOTA_FAIL_MODE=closed)는 503 + Retry-After', async () => {
        const err = new QuotaUnavailableError(new Error('redis down'));
        rejectWith(err);
        const res = await send(false);
        expect(res.status).toBe(503);
        expect(res.headers['retry-after']).toBe(String(err.retryAfterSeconds));
        expect(res.body).toEqual({
            error: { message: err.message, type: 'server_error', code: 'quota_unavailable' },
        });
    });

    it('스트리밍은 헤더가 이미 나가 200 이지만 오류 이벤트에 type·code 를 싣는다', async () => {
        const err = new QuotaExceededError('weekly', 5000, 4000, 400_000);
        rejectWith(err);
        const res = await send(true);
        expect(res.status).toBe(200);
        const events = sseEvents(res.text);
        expect(events[events.length - 1]).toBe('[DONE]');
        expect(JSON.parse(events[events.length - 2])).toEqual({
            error: { message: err.message, type: 'tokens', code: 'rate_limit_exceeded' },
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
