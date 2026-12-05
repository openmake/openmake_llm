/**
 * WS 오류 안내의 언어 — 웹이 chat 요청에 싣는 화면 언어(`uiLanguage`)는 error 이벤트 message 의 언어만 정한다(2026-12-05).
 * 답변 언어(설정 `language`·메시지 감지)와 답변과 함께 저장되는 부분 응답 안내는 종전대로 답변 언어다.
 * 실제 WS 핸들러 → 실제 sendChatError 경로를 돌리고, 파이프라인(processChat)·DB 경계만 막는다.
 */
import type { WebSocket } from 'ws';

const processChat = jest.fn();
const searched = jest.fn();
const savedAssistant = jest.fn();
jest.mock('../../chat/request-handler', () => ({
    ChatRequestError: class ChatRequestError extends Error {},
    ChatRequestHandler: {
        resolveUserContextFromWebSocket: () => ({ userId: 'u1', userRole: 'user', userTier: 'free' }),
        processChat: (p: unknown) => processChat(p),
    },
}));
jest.mock('../../chat/request-persistence', () => ({
    saveAssistantMessage: async (...a: unknown[]) => { savedAssistant(...a); return 'msg-1'; },
}));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({
    buildWebSearchContext: async (p: { userLang: string }) => { searched(p.userLang); return { webSearchContext: '', sources: [] }; },
}));
jest.mock('../../services/chat-service/turn-integrations', () => ({ collectContextRefs: () => undefined, collectTurnContexts: async () => ({ sources: [] }) }));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../chat/model-selector', () => ({ selectOptimalModel: async () => ({ model: 'm1', reason: '' }) }));
jest.mock('../../data/conversation-debug-queue', () => ({ enqueueDebugCapture: async () => null, DEBUG_QUEUE_TTL_MS: { 'auto-error': 1 } }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ onChatStart: async () => undefined, onChatEnd: async () => undefined }) }));

import { handleChatMessage } from '../ws-chat-handler';
import { WS_ERROR_MESSAGES, resolveNoticeLanguage } from '../ws-chat-locales';
import { QuotaUnavailableError } from '../../errors/quota-unavailable.error';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';
import type { ChatRequestParams } from '../../chat/request-handler-types';

const SESSION = 'session-0001-abcd'; // 10자 이상 — 부분 응답 저장 대상
const KO_MESSAGE = '오늘 서울 날씨 어때?';

/** 토큰 하나를 흘린 뒤 실패하는 파이프라인으로 한 턴을 돌리고, 보낸 error 이벤트·저장한 부분 응답·파이프라인 인자를 돌려준다 */
async function failTurn(msg: Partial<WSMessage>, error: Error = new Error('boom')) {
    processChat.mockReset().mockImplementation(async (p: ChatRequestParams) => {
        p.onToken?.('부분 답');
        throw error;
    });
    const sent: Array<Record<string, unknown>> = [];
    const sock = { OPEN: 1, readyState: 1, bufferedAmount: 0, send: (s: string) => sent.push(JSON.parse(s)) };
    const extWs = Object.assign(sock, { _abortController: null, _authenticatedUserId: 'u1', _authenticatedUserRole: 'user' }) as unknown as ExtendedWebSocket;
    const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
    await handleChatMessage(sock as unknown as WebSocket, { type: 'chat', model: 'm1', sessionId: SESSION, message: KO_MESSAGE, ...msg } as WSMessage, {
        cluster: {} as never, extWs, logger,
    });
    expect(processChat).toHaveBeenCalledTimes(1); // 미호출이면 아래 단언이 엉뚱한 경로(입력 검증 오류)를 본다
    const errors = sent.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(savedAssistant).toHaveBeenCalledTimes(1);
    return {
        error: errors[0],
        partial: String(savedAssistant.mock.calls[0][2]),
        params: processChat.mock.calls[0][0] as ChatRequestParams,
        searchLang: searched.mock.lastCall?.[0],
    };
}

beforeEach(() => { savedAssistant.mockReset(); searched.mockReset(); });

describe('resolveNoticeLanguage', () => {
    it.each(Object.keys(WS_ERROR_MESSAGES))('안내 문구가 있는 화면 언어 %s 는 그대로 쓴다', (lang) => {
        expect(resolveNoticeLanguage(lang, lang === 'ko' ? 'en' : 'ko')).toBe(lang);
    });

    it('앞뒤 공백은 무시한다', () => {
        expect(resolveNoticeLanguage(' en ', 'ko')).toBe('en');
    });

    it.each([undefined, null, 42, {}, '', '   ', 'xx', 'EN', 'en-US', '__proto__', 'constructor', 'toString'])(
        '없거나 모르는 값(%p)은 답변 언어',
        (ui) => {
            expect(resolveNoticeLanguage(ui, 'ko')).toBe('ko');
            expect(resolveNoticeLanguage(ui, 'ja')).toBe('ja');
        },
    );
});

describe('WS 핸들러 — 오류 안내는 화면 언어, 답변 언어는 그대로', () => {
    it('화면 en + 한국어 메시지 → 오류 안내는 영어, 답변 언어·부분 응답 안내는 한국어', async () => {
        const r = await failTurn({ uiLanguage: 'en' });
        expect(r.error.message).toBe(WS_ERROR_MESSAGES.en.genericError);
        expect(r.partial).toBe(`부분 답\n\n> ⚠️ ${WS_ERROR_MESSAGES.ko.partialInterrupted}`);
        expect(r.searchLang).toBe('ko'); // 답변 쪽(검색 문맥)은 메시지 감지 그대로
        expect(r.params.userLanguagePreference).toBeUndefined(); // 화면 언어가 답변 언어 설정으로 새지 않는다
        expect(r.params).not.toHaveProperty('uiLanguage');
    });

    it('쿼터 저장소 장애 안내도 화면 언어(errorType·retryAfter 는 그대로)', async () => {
        const r = await failTurn({ uiLanguage: 'en' }, new QuotaUnavailableError(new Error('redis down')));
        expect(r.error).toMatchObject({
            type: 'error',
            message: `⚠️ ${WS_ERROR_MESSAGES.en.quotaUnavailable}`,
            errorType: 'quota_unavailable',
            retryAfter: 30,
        });
    });

    it('설정 언어(ja)가 있어도 오류 안내는 화면 언어(de), 답변 언어·부분 응답 안내는 설정 언어', async () => {
        const r = await failTurn({ uiLanguage: 'de', language: 'ja' });
        expect(r.error.message).toBe(WS_ERROR_MESSAGES.de.genericError);
        expect(r.partial).toContain(WS_ERROR_MESSAGES.ja.partialInterrupted);
        expect(r.params.userLanguagePreference).toBe('ja');
        expect(r.searchLang).toBe('ja');
    });

    it.each([
        ['화면 언어 없음(iOS·구 웹)', {}],
        ['모르는 화면 언어', { uiLanguage: 'xx' }],
    ])('%s → 종전대로 답변 언어로 안내', async (_label, extra) => {
        const r = await failTurn(extra as Partial<WSMessage>);
        expect(r.error.message).toBe(WS_ERROR_MESSAGES.ko.genericError);
        expect(r.partial).toContain(WS_ERROR_MESSAGES.ko.partialInterrupted);
    });
});
