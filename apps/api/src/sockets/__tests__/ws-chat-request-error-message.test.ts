/**
 * WS 요청 거절(ChatRequestError) 안내 — 거절 종류(code)가 있으면 오류 안내 언어의 문구로 보낸다(2026-12-05).
 * 종류가 없으면 원문(message) 그대로다. REST 는 이 경로를 쓰지 않아 원문 그대로다.
 */
import { sendChatError } from '../ws-chat-errors';
import { WS_REQUEST_ERROR_MESSAGES } from '../ws-chat-locales';
import { ChatRequestError, type ChatRequestErrorCode } from '../../chat/request-handler';
import type { createLogger } from '../../utils/logger';

function send(error: unknown, userLang: string): Record<string, unknown> {
    const out = jest.fn();
    const log = { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() };
    sendChatError(error, {
        out, log: log as unknown as ReturnType<typeof createLogger>, userLang,
        validSessionId: undefined, message: 'hi', authenticatedUserId: 'u1', selectedModel: undefined, tokenCount: 0, partialAssistantResponse: '',
    });
    expect(out).toHaveBeenCalledTimes(1);
    return out.mock.calls[0][0] as Record<string, unknown>;
}

// 거절 지점이 던지는 한국어 원문(request-handler·inbound-images)과 종류
const CASES: Array<[ChatRequestErrorCode, string, number, keyof (typeof WS_REQUEST_ERROR_MESSAGES)['ko']]> = [
    ['session_forbidden', '이 세션에 접근할 권한이 없습니다', 403, 'sessionForbidden'],
    ['inbound_image_too_many', '이미지 주소가 너무 많습니다', 400, 'imageUrlTooMany'],
    ['inbound_image_fetch_failed', '이미지 주소를 가져올 수 없습니다', 400, 'imageUrlFetchFailed'],
    ['inbound_image_unsupported_scheme', '지원하지 않는 이미지 주소 형식입니다', 400, 'imageUrlUnsupported'],
];

describe('sendChatError — ChatRequestError', () => {
    it.each(CASES)('%s: 오류 안내 언어(en·ja·ko)의 문구 — ko 는 해요체 안내(던진 합니다체 원문이 아니다)', (code, original, status, key) => {
        const error = new ChatRequestError(original, status, code);
        expect(send(error, 'en')).toEqual({ type: 'error', message: WS_REQUEST_ERROR_MESSAGES.en[key] });
        expect(send(error, 'ja')).toEqual({ type: 'error', message: WS_REQUEST_ERROR_MESSAGES.ja[key] });
        expect(send(error, 'ko')).toEqual({ type: 'error', message: WS_REQUEST_ERROR_MESSAGES.ko[key] });
        expect(WS_REQUEST_ERROR_MESSAGES.ko[key]).not.toBe(original);
        expect(WS_REQUEST_ERROR_MESSAGES.ko[key]).toMatch(/요\.$/);
        expect(WS_REQUEST_ERROR_MESSAGES.en[key]).not.toBe(original);
    });

    it('종류가 없으면 원문 그대로', () => {
        expect(send(new ChatRequestError('원문 안내', 400), 'en')).toEqual({ type: 'error', message: '원문 안내' });
    });
});
