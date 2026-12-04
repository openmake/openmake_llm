/**
 * WS 쿼터 저장소 장애 안내(errorType `quota_unavailable`) — 사용자 언어의 공개 문구로 보내고 설정 이름(QUOTA_FAIL_MODE)은
 * 내보내지 않는다. 원문은 내부 로그에만. ko·en 은 REST·SSE·OpenAI 호환 503 의 공개 문구와 같다.
 */
import { WS_ERROR_MESSAGES, WS_PROVIDER_ERROR_MESSAGES } from '../ws-chat-locales';
import { sendChatError } from '../ws-chat-errors';
import { QuotaUnavailableError, QUOTA_UNAVAILABLE_PUBLIC_MESSAGES } from '../../errors/quota-unavailable.error';
import type { createLogger } from '../../utils/logger';

const SETTING = 'QUOTA_FAIL_MODE';
const LANGS = Object.keys(WS_ERROR_MESSAGES);

function send(userLang: string) {
    const out = jest.fn();
    const log = { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() };
    sendChatError(new QuotaUnavailableError(new Error('redis down')), {
        out,
        log: log as unknown as ReturnType<typeof createLogger>,
        userLang,
        validSessionId: undefined,
        message: 'hi',
        authenticatedUserId: 'u1',
        selectedModel: undefined,
        tokenCount: 0,
        partialAssistantResponse: '',
    });
    expect(out).toHaveBeenCalledTimes(1);
    return { payload: out.mock.calls[0][0] as Record<string, unknown>, log };
}

describe('WS_ERROR_MESSAGES.quotaUnavailable', () => {
    it('다른 WS 안내와 같은 7개 언어', () => {
        expect(LANGS).toHaveLength(7);
        expect([...LANGS].sort()).toEqual(Object.keys(WS_PROVIDER_ERROR_MESSAGES).sort());
    });

    it.each(LANGS)('%s: 비어 있지 않고 설정 이름이 없다', (lang) => {
        const m = WS_ERROR_MESSAGES[lang].quotaUnavailable;
        expect(m.trim()).not.toBe('');
        expect(m).not.toContain(SETTING);
        expect(m).not.toMatch(/closed/i);
    });

    it('ko·en 은 REST·SSE·OpenAI 호환 503 의 공개 문구와 같다', () => {
        expect(WS_ERROR_MESSAGES.ko.quotaUnavailable).toBe(QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.ko);
        expect(WS_ERROR_MESSAGES.en.quotaUnavailable).toBe(QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.en);
    });
});

describe('sendChatError — QuotaUnavailableError', () => {
    it.each(LANGS)('%s: 사용자 언어의 공개 문구 + errorType·retryAfter, 설정 이름은 로그에만', (lang) => {
        const { payload, log } = send(lang);
        expect(payload).toEqual({
            type: 'error',
            message: `⚠️ ${WS_ERROR_MESSAGES[lang].quotaUnavailable}`,
            errorType: 'quota_unavailable',
            retryAfter: 30,
        });
        expect(JSON.stringify(payload)).not.toContain(SETTING);
        expect(log.error.mock.calls.flat().join(' ')).toContain(`${SETTING}=closed`);
    });

    it('미지원 언어는 en', () => {
        expect(send('xx').payload.message).toBe(`⚠️ ${QUOTA_UNAVAILABLE_PUBLIC_MESSAGES.en}`);
    });
});
