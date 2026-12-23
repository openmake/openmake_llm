/**
 * WS 연결 단계 오류 안내 문구·언어 선택(ws-connection-locales) — 2026-12-05.
 * 실제 연결 경로는 ws-connection-notice-language.socket.test.ts.
 */
import { WS_CONNECT_QUERY } from '@openmake/config';
import {
    WS_CONNECTION_ERROR_MESSAGES, connectionErrorFrame, connectionErrorMessage, connectionNoticeLanguage, nextConnectionNoticeLanguage,
    type WsConnectionErrorKey,
} from '../ws-connection-locales';
import { WS_ERROR_MESSAGES } from '../ws-chat-locales';

/** 연결 단계 한국어 안내 — 해요체(2026-12-13, 종전 합니다체에서 끝맺음만 바꿈). 글자를 비교하는 클라이언트는 없다 */
const KO: Record<WsConnectionErrorKey, string> = {
    originRejected: '허용되지 않은 Origin이에요.',
    connectionRateLimited: '연결 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.',
    userConnectionRateLimited: '사용자 연결 요청 한도를 초과했어요. 잠시 후 다시 시도해 주세요.',
    connectionLimitExceeded: '동시 WebSocket 세션 한도를 초과했어요. 기존 세션을 종료한 뒤 다시 시도해 주세요.',
    tokenExpired: '인증 토큰이 만료됐어요. 다시 로그인해 주세요.',
    messageTooLarge: '메시지가 너무 커요.',
    invalidMessage: '잘못된 메시지 형식이에요.',
    messageRateLimited: '메시지 전송이 너무 빨라요. 잠시 후 다시 시도해 주세요.',
    authRefreshFailed: '인증 갱신에 실패했어요. 다시 로그인해 주세요.',
    refreshUserMismatch: '다른 사용자 토큰으로는 세션을 갱신할 수 없어요.',
    apiKeyScopeDenied: '이 API 키의 스코프로는 할 수 없는 요청이에요. 필요한 스코프의 키를 발급해 주세요.',
    earlyBufferOverflow: '인증이 끝나기 전에 보낸 메시지가 너무 많거나 커요. 연결 후 init 을 받고 다시 보내 주세요.',
};

describe('WS_CONNECTION_ERROR_MESSAGES', () => {
    it('WS 오류 안내와 같은 7개 언어이고, 언어마다 모든 열쇠가 빈 값 없이 있다', () => {
        expect(Object.keys(WS_CONNECTION_ERROR_MESSAGES).sort()).toEqual(Object.keys(WS_ERROR_MESSAGES).sort());
        for (const [lang, table] of Object.entries(WS_CONNECTION_ERROR_MESSAGES)) {
            expect([lang, Object.keys(table).sort()]).toEqual([lang, Object.keys(KO).sort()]);
            for (const text of Object.values(table)) expect(text.trim()).not.toBe('');
        }
    });

    it('ko 는 해요체 안내이고, 다른 언어는 한국어가 아니다', () => {
        expect(WS_CONNECTION_ERROR_MESSAGES.ko).toEqual(KO);
        for (const text of Object.values(WS_CONNECTION_ERROR_MESSAGES.ko)) expect(text).not.toMatch(/니다\.?$/);
        for (const [lang, table] of Object.entries(WS_CONNECTION_ERROR_MESSAGES)) {
            if (lang === 'ko') continue;
            for (const text of Object.values(table)) expect([lang, /[가-힣]/.test(text)]).toEqual([lang, false]);
        }
    });
});

describe('connectionNoticeLanguage — 연결 주소의 화면 언어 쿼리', () => {
    it.each([
        [undefined, 'ko'],
        ['/', 'ko'],
        [`/?${WS_CONNECT_QUERY.UI_LANGUAGE}=en`, 'en'],
        ['/?a=1&uiLanguage=ja', 'ja'],
        ['/?uiLanguage=%20zh%20', 'zh'],
        ['/?uiLanguage=de&uiLanguage=fr', 'de'],
        ['/?uiLanguage=', 'ko'],
        ['/?uiLanguage=xx', 'ko'],
        ['/?uiLanguage=en-US', 'ko'],
        ['/?uiLanguage=EN', 'ko'],
        ['/?uiLanguage=__proto__', 'ko'],
        ['/?uiLanguage=toString', 'ko'],
        ['/?uiLanguage=%E0%A4%A', 'ko'],
        ['/?lang=en', 'ko'],
    ])('%p → %p', (url, expected) => {
        expect(connectionNoticeLanguage(url)).toBe(expected);
    });
});

describe('nextConnectionNoticeLanguage — chat 의 uiLanguage 로 갱신', () => {
    it.each([
        [undefined, 'en', 'en'],
        ['ko', 'ja', 'ja'],
        ['de', 'xx', 'de'],
        ['de', undefined, 'de'],
        ['de', 42, 'de'],
        [undefined, undefined, 'ko'],
    ])('지금 %p + chat %p → %p', (current, uiLanguage, expected) => {
        expect(nextConnectionNoticeLanguage(current, uiLanguage)).toBe(expected);
    });
});

describe('connectionErrorMessage·connectionErrorFrame', () => {
    it('언어를 정하지 않은 연결은 한국어, 정했으면 그 언어', () => {
        expect(connectionErrorMessage(undefined, 'tokenExpired')).toBe(KO.tokenExpired);
        expect(connectionErrorMessage('en', 'tokenExpired')).toBe(WS_CONNECTION_ERROR_MESSAGES.en.tokenExpired);
        expect(JSON.parse(connectionErrorFrame('ja', 'invalidMessage'))).toEqual({ type: 'error', message: WS_CONNECTION_ERROR_MESSAGES.ja.invalidMessage });
    });
});
