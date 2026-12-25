/**
 * POST /api/chat/structured — 대화 기록 영속화 회귀 테스트.
 *
 * 2026-08-07: structured 라우트가 composeStructuredAnswer 를 직접 호출하면서
 * 사용자 질문·구조화 답변을 conversation DB 에 전혀 저장하지 않던 결함의 회귀 가드.
 * request-persistence 헬퍼(ensureSession/saveUserMessage/saveAssistantMessage)를
 * 재사용해 저장하며, saveHistory === false 는 본문 저장을 생략하고, 저장 실패는
 * 응답을 죽이지 않아야(fail-open) 한다.
 */
import express from 'express';
import request from 'supertest';

// 무거운 의존성 mock — 라우트의 저장 배선만 검증한다.
const ensureSession = jest.fn();
const saveUserMessage = jest.fn();
const saveAssistantMessage = jest.fn();
jest.mock('../../chat/request-persistence', () => ({
    ensureSession: (...a: unknown[]) => ensureSession(...a),
    saveUserMessage: (...a: unknown[]) => saveUserMessage(...a),
    saveAssistantMessage: (...a: unknown[]) => saveAssistantMessage(...a),
}));

const composeStructuredAnswer = jest.fn();
jest.mock('../../services/answer-composer', () => ({
    composeStructuredAnswer: (...a: unknown[]) => composeStructuredAnswer(...a),
}));

jest.mock('../../tools/web-search/build-search-context', () => ({
    buildWebSearchContext: jest.fn().mockResolvedValue({ webSearchContext: '' }),
}));

jest.mock('../../llm/client', () => ({
    createClient: jest.fn(() => ({ model: 'test-model', chat: jest.fn() })),
}));

import chatRouter from '../../routes/chat.routes';
import { errorHandler } from '../../utils/error-handler';

const MARKDOWN = '# 제목\n\n답변 본문';
const COMPOSED = {
    intent: 'explanation',
    structured: { intent: 'explanation', title: '제목', conclusion: '결론', sections: [], confidence: 'high' },
    markdown: MARKDOWN,
};

const mkApp = () => {
    const app = express();
    app.use(express.json());
    app.use('/api/chat', chatRouter);
    app.use(errorHandler); // 운영과 같이 마지막에 — 쿼터 오류는 라우트가 던지고 여기서 응답한다
    return app;
};

const post = (body: Record<string, unknown>) =>
    request(mkApp()).post('/api/chat/structured').send(body);

describe('POST /api/chat/structured — 대화 기록 영속화', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        ensureSession.mockResolvedValue('sess-new');
        composeStructuredAnswer.mockResolvedValue(COMPOSED);
    });

    it('sessionId 미지정 시 ensureSession 으로 자동 생성하고 질문·답변을 저장한다', async () => {
        const res = await post({ message: '안녕', anonSessionId: 'anon-xyz', userLanguage: 'ko' });

        expect(res.status).toBe(200);
        expect(ensureSession).toHaveBeenCalledTimes(1);
        // (sessionId, authenticatedUserId, message, anonSessionId, userRole)
        expect(ensureSession.mock.calls[0][0]).toBeUndefined();
        expect(ensureSession.mock.calls[0][2]).toBe('안녕');
        expect(ensureSession.mock.calls[0][3]).toBe('anon-xyz');

        // user 메시지 = 원 질문, persistContent(마지막 인자) = true
        expect(saveUserMessage).toHaveBeenCalledWith('sess-new', 'anon-xyz', '안녕', 'test-model', true);
        // assistant 메시지 = 렌더된 마크다운, persistContent = true
        const asstCall = saveAssistantMessage.mock.calls[0];
        expect(asstCall[0]).toBe('sess-new');
        expect(asstCall[2]).toBe(MARKDOWN);
        expect(asstCall[5]).toBe(true);

        // 응답 본문에 세션 id 노출 (클라이언트 세션 연속용)
        expect(res.body?.data?.sessionId).toBe('sess-new');
    });

    it('saveHistory === false 는 본문 저장을 생략한다(persistContent=false)', async () => {
        const res = await post({ message: '안녕', anonSessionId: 'anon-xyz', saveHistory: false });

        expect(res.status).toBe(200);
        expect(saveUserMessage).toHaveBeenCalledWith('sess-new', 'anon-xyz', '안녕', 'test-model', false);
        expect(saveAssistantMessage.mock.calls[0][5]).toBe(false);
    });

    it('저장 실패는 응답을 죽이지 않는다(fail-open)', async () => {
        ensureSession.mockRejectedValue(new Error('DB down'));

        const res = await post({ message: '안녕', anonSessionId: 'anon-xyz' });

        expect(res.status).toBe(200);
        expect(res.body?.data?.markdown).toBe(MARKDOWN);
        // 저장 실패 시 세션 id 는 노출되지 않는다
        expect(res.body?.data?.sessionId).toBeUndefined();
    });

    it('사용자 쿼터 초과는 글로벌 errorHandler 의 429 RATE_LIMITED — Retry-After 헤더와 본문 retryAfter(초)', async () => {
        const { QuotaExceededError } = await import('../../errors/quota-exceeded.error');
        const quotaErr = new QuotaExceededError('hourly', 1200, 1000, 1800);
        quotaErr.approvalRequestId = 'req-1';
        composeStructuredAnswer.mockRejectedValue(quotaErr);

        const res = await post({ message: '안녕', anonSessionId: 'anon-xyz' });

        expect(res.status).toBe(429);
        expect(res.headers['retry-after']).toBe('1800');
        // REST /api/chat 과 같은 본문 — 한도 종류·사용량·다시 시도까지 남은 초·승인 요청 id
        expect(res.body.success).toBe(false);
        expect(res.body.error).toEqual({
            code: 'RATE_LIMITED',
            message: quotaErr.message,
            details: { reason: 'QUOTA_EXCEEDED', quotaType: 'hourly', used: 1200, limit: 1000, retryAfter: 1800, approvalRequestId: 'req-1' },
        });
    });

    it('쿼터 저장소 장애는 글로벌 errorHandler 의 503 SERVICE_UNAVAILABLE — Retry-After 헤더와 본문 retryAfter(초)', async () => {
        const { QuotaUnavailableError, QUOTA_UNAVAILABLE_PUBLIC_MESSAGES } = await import('../../errors/quota-unavailable.error');
        const unavailable = new QuotaUnavailableError(new Error('kv down'));
        composeStructuredAnswer.mockRejectedValue(unavailable);

        const res = await post({ message: '안녕', anonSessionId: 'anon-xyz' });

        expect(res.status).toBe(503);
        expect(res.headers['retry-after']).toBe(String(unavailable.retryAfterSeconds));
        expect(res.body.success).toBe(false);
        expect(res.body.error).toEqual({
            code: 'SERVICE_UNAVAILABLE',
            message: QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.ko,
            details: { retryAfter: unavailable.retryAfterSeconds },
        });
        expect(JSON.stringify(res.body)).not.toContain('QUOTA_FAIL_MODE');
    });

    it('쿼터가 아닌 오류는 종전대로 라우트가 { error, code } 로 응답한다', async () => {
        composeStructuredAnswer.mockRejectedValue(new Error('boom'));

        const res = await post({ message: '안녕', anonSessionId: 'anon-xyz' });

        expect(res.status).toBe(500);
        expect(res.headers['retry-after']).toBeUndefined();
        expect(res.body).toEqual({ error: 'boom', code: 'STRUCTURED_ERROR' });
    });
});
