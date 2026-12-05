/**
 * POST /api/chat/structured — 선호 언어(userLanguage)가 문자열이 아니면(숫자·객체·배열) 선호 없음과 같다.
 * 종전엔 구조화 합성의 `(userLanguage || 'ko').toLowerCase()` 에서 500(내부 오류 문구가 응답에 실림)이었다.
 * 문자열은 종전대로 그대로 쓴다 — 지원 목록 밖 변형(ko-KR·KO·en-US)도 지금 구조화 답변 언어(ko/en)를 정한다.
 * 실제 라우트 → 실제 composeStructuredAnswer 를 돌리고, 저장·웹검색·모델 경계만 막는다.
 */
import express from 'express';
import request from 'supertest';

jest.mock('../../chat/request-persistence', () => ({
    ensureSession: async () => 'sess-new', saveUserMessage: async () => undefined, saveAssistantMessage: async () => 'msg-1',
}));
const searched = jest.fn();
jest.mock('../../tools/web-search/build-search-context', () => ({
    buildWebSearchContext: async (p: { userLang: unknown }) => { searched(p.userLang); return { webSearchContext: '' }; },
}));
const systemPrompts: string[] = [];
jest.mock('../../llm/client', () => ({
    createClient: jest.fn(() => ({
        model: 'test-model',
        chat: jest.fn(async (messages: Array<{ role: string; content: string }>) => { systemPrompts.push(messages[0].content); return { content: '{}' }; }),
    })),
}));

import chatRouter from '../../routes/chat.routes';
import { errorHandler } from '../../utils/error-handler';

const mkApp = () => {
    const app = express();
    app.use(express.json());
    app.use('/api/chat', chatRouter);
    app.use(errorHandler);
    return app;
};

/** 응답 상태 · 검색 문맥에 넘긴 언어 · 구조화 합성 시스템 프롬프트의 언어(한글이 있으면 ko) */
async function post(message: string, userLanguage?: unknown) {
    jest.clearAllMocks();
    systemPrompts.length = 0;
    const res = await request(mkApp()).post('/api/chat/structured').send({ message, anonSessionId: 'anon-xyz', ...(userLanguage !== undefined ? { userLanguage } : {}) });
    const system = systemPrompts[0] ?? '';
    return { status: res.status, search: searched.mock.lastCall?.[0], composer: system ? (/[가-힣]/.test(system) ? 'ko' : 'en') : undefined };
}

const KO = '타입스크립트가 뭐야?';
const EN = 'What is TypeScript?';

describe('POST /api/chat/structured — userLanguage 입구', () => {
    it.each([
        [KO, 123], [KO, { a: 1 }], [EN, ['ko']], [EN, true],
    ])('문자열이 아닌 값은 선호 없음과 같다 (%s, %p)', async (message, userLanguage) => {
        const none = await post(message);
        expect(none.status).toBe(200);
        expect(await post(message, userLanguage)).toEqual(none);
    });

    it('문자열은 종전대로 — 지원 언어·변형 모두 그 값으로 구조화 답변 언어를 정한다', async () => {
        expect(await post(EN, 'ko')).toEqual({ status: 200, search: 'ko', composer: 'ko' });
        expect(await post(EN, 'ko-KR')).toEqual({ status: 200, search: 'ko-KR', composer: 'ko' });
        expect(await post(EN, 'KO')).toEqual({ status: 200, search: 'KO', composer: 'ko' });
        expect(await post(KO, 'en-US')).toEqual({ status: 200, search: 'en-US', composer: 'en' });
        expect(await post(KO, '')).toEqual({ status: 200, search: 'ko', composer: 'ko' });
    });
});
