/**
 * WS 오류 안내의 언어 — 웹이 chat 요청에 싣는 화면 언어(`uiLanguage`)는 error 이벤트 message 의 언어만 정한다(2026-12-05).
 * 답변 언어(설정 `language`·메시지 감지)와 답변과 함께 저장되는 부분 응답 안내는 종전대로 답변 언어다.
 * 처리 중 오류(sendChatError)와 처리 전 거절(입력 검증·일일 채팅 한도)이 모두 같은 언어를 쓴다.
 * 실제 WS 핸들러 → 실제 sendChatError 경로를 돌리고, 파이프라인(processChat)·한도 저장소·DB 경계만 막는다.
 */
import type { WebSocket } from 'ws';

const processChat = jest.fn();
const searched = jest.fn();
const savedAssistant = jest.fn();
const rateLimited = jest.fn();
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
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => rateLimited() }));
jest.mock('../../tools/web-search/build-search-context', () => ({
    buildWebSearchContext: async (p: { userLang: string }) => { searched(p.userLang); return { webSearchContext: '', sources: [] }; },
}));
jest.mock('../../services/chat-service/turn-integrations', () => ({ collectContextRefs: () => undefined, collectTurnContexts: async () => ({ sources: [] }) }));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../chat/model-selector', () => ({ selectOptimalModel: async () => ({ model: 'm1', reason: '' }) }));
jest.mock('../../data/conversation-debug-queue', () => ({ enqueueDebugCapture: async () => null, DEBUG_QUEUE_TTL_MS: { 'auto-error': 1 } }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ onChatStart: async () => undefined, onChatEnd: async () => undefined }) }));

import { handleChatMessage } from '../ws-chat-handler';
import {
    CURRENT_EVENTS_KEYWORDS, WEB_SEARCH_TEMPLATES, WS_ERROR_MESSAGES, WS_PROVIDER_ERROR_MESSAGES, WS_PROVIDER_REJECTED_MESSAGES,
    WS_QUOTA_EXCEEDED_MESSAGES, WS_REQUEST_ERROR_MESSAGES, getLocalizedTemplate, requestErrorMessage, resolveNoticeLanguage,
} from '../ws-chat-locales';
import { WS_CONNECTION_ERROR_MESSAGES } from '../ws-connection-locales';
import { QuotaUnavailableError } from '../../errors/quota-unavailable.error';
import { FILE_ATTACH_LIMITS } from '../../config/runtime-limits';
import { getChatModes } from '../../services/chat-service/chat-modes';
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

beforeEach(() => { savedAssistant.mockReset(); searched.mockReset(); rateLimited.mockReset().mockReturnValue(null); });

/** 처리 전에 거절되는 한 턴 — 보낸 error 이벤트의 message 를 돌려준다. 파이프라인에 닿지 않아야 한다 */
async function rejectedTurn(msg: Partial<WSMessage>): Promise<string> {
    processChat.mockReset();
    const sent: Array<Record<string, unknown>> = [];
    const sock = { OPEN: 1, readyState: 1, bufferedAmount: 0, send: (s: string) => sent.push(JSON.parse(s)) };
    const extWs = Object.assign(sock, { _abortController: null, _authenticatedUserId: 'u1', _authenticatedUserRole: 'user' }) as unknown as ExtendedWebSocket;
    const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
    await handleChatMessage(sock as unknown as WebSocket, { type: 'chat', model: 'm1', sessionId: SESSION, ...msg } as WSMessage, {
        cluster: {} as never, extWs, logger,
    });
    expect(processChat).not.toHaveBeenCalled();
    expect(sent.map((e) => e.type)).toEqual(['error']);
    return String(sent[0].message);
}

const tooManyFiles = () => Array.from({ length: FILE_ATTACH_LIMITS.MAX_FILES + 1 }, (_, i) => ({ name: `f${i}.txt`, content: 'x' }));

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

describe('getLocalizedTemplate', () => {
    // 호출부가 넘기는 언어별 맵 전부 — 채팅 모드(add-on)의 첨부 거절 문구 포함
    const maps: Array<[string, Record<string, unknown>]> = [
        ['CURRENT_EVENTS_KEYWORDS', CURRENT_EVENTS_KEYWORDS],
        ['WEB_SEARCH_TEMPLATES', WEB_SEARCH_TEMPLATES],
        ['WS_ERROR_MESSAGES', WS_ERROR_MESSAGES],
        ['WS_REQUEST_ERROR_MESSAGES', WS_REQUEST_ERROR_MESSAGES],
        ['WS_QUOTA_EXCEEDED_MESSAGES', WS_QUOTA_EXCEEDED_MESSAGES],
        ['WS_PROVIDER_ERROR_MESSAGES', WS_PROVIDER_ERROR_MESSAGES],
        ['WS_PROVIDER_REJECTED_MESSAGES', WS_PROVIDER_REJECTED_MESSAGES],
        ['WS_CONNECTION_ERROR_MESSAGES', WS_CONNECTION_ERROR_MESSAGES],
        ...getChatModes().flatMap((m) => m.inputPolicy.rejectFileAttachmentsMessages
            ? [[`${m.id}.rejectFileAttachmentsMessages`, m.inputPolicy.rejectFileAttachmentsMessages] as [string, Record<string, unknown>]]
            : []),
    ];
    const fallback = (map: Record<string, unknown>) => map.en ?? Object.values(map)[0];

    it.each(maps)('%s: 맵에 있는 언어는 그 값, 모르는 언어는 en', (_name, map) => {
        for (const lang of Object.keys(map)) expect(getLocalizedTemplate(map, lang)).toBe(map[lang]);
        expect(getLocalizedTemplate(map, 'xx')).toBe(fallback(map));
    });

    it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf'])('프로토타입 키(%s)는 모르는 언어처럼 en', (lang) => {
        for (const [, map] of maps) expect(getLocalizedTemplate(map, lang)).toBe(fallback(map));
    });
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

describe('WS_REQUEST_ERROR_MESSAGES — 처리 전 거절 안내', () => {
    const KO = { // 한국어 안내 — 해요체(시안 v2 오류 안내와 같은 말투, 2026-12-13)
        messageRequired: '메시지를 입력해 주세요.',
        tooManyImages: '이미지는 최대 {max}개까지 첨부할 수 있어요.',
        tooManyFiles: '파일은 최대 {max}개까지 첨부할 수 있어요.',
        invalidImageFormat: '이미지 형식이 올바르지 않아요.',
        imageTooLarge: '이미지 데이터가 너무 커요.',
        dailyChatLimit: '하루 채팅 한도({limit}회)를 넘었어요.',
        sessionForbidden: '이 대화에 접근할 권한이 없어요.',
        imageUrlTooMany: '이미지 주소가 너무 많아요.',
        imageUrlFetchFailed: '이미지 주소에서 이미지를 가져오지 못했어요.',
        imageUrlUnsupported: '지원하지 않는 이미지 주소 형식이에요.',
    };

    it('다른 WS 안내와 같은 7개 언어, ko 는 해요체', () => {
        expect(Object.keys(WS_REQUEST_ERROR_MESSAGES).sort()).toEqual(Object.keys(WS_ERROR_MESSAGES).sort());
        expect(WS_REQUEST_ERROR_MESSAGES.ko).toEqual(KO);
    });

    it.each(Object.keys(WS_REQUEST_ERROR_MESSAGES))('%s: 모든 안내가 있고 자리표시자가 맞다', (lang) => {
        const m = WS_REQUEST_ERROR_MESSAGES[lang];
        expect(Object.keys(m).sort()).toEqual(Object.keys(KO).sort());
        for (const [key, text] of Object.entries(m)) {
            expect(text.trim()).not.toBe('');
            const holes = text.match(/\{[a-z]+\}/g) ?? [];
            const expected = key === 'dailyChatLimit' ? ['{limit}'] : key.startsWith('tooMany') ? ['{max}'] : [];
            expect([key, holes]).toEqual([key, expected]);
        }
    });

    it('자리표시자를 채우고, 모르는 언어는 en', () => {
        expect(requestErrorMessage('en', 'tooManyFiles', { max: 5 })).toBe('You can attach up to 5 files.');
        expect(requestErrorMessage('ko', 'dailyChatLimit', { limit: 20 })).toBe('하루 채팅 한도(20회)를 넘었어요.');
        expect(requestErrorMessage('xx', 'messageRequired')).toBe(WS_REQUEST_ERROR_MESSAGES.en.messageRequired);
    });
});

describe('WS 핸들러 — 처리 전 거절·일일 한도도 오류 안내 언어', () => {
    const files = FILE_ATTACH_LIMITS.MAX_FILES;

    it('화면 en + 한국어 메시지 + 파일 초과 → 영어', async () => {
        expect(await rejectedTurn({ message: KO_MESSAGE, files: tooManyFiles(), uiLanguage: 'en' } as Partial<WSMessage>))
            .toBe(`You can attach up to ${files} files.`);
    });

    it('화면 언어 없음 + 한국어 메시지 → 한국어 문구', async () => {
        expect(await rejectedTurn({ message: KO_MESSAGE, files: tooManyFiles() } as Partial<WSMessage>))
            .toBe(`파일은 최대 ${files}개까지 첨부할 수 있어요.`);
    });

    it('화면 언어가 없으면 답변 언어 — 설정 언어(ja)가 먼저, 없으면 메시지 감지(en)', async () => {
        expect(await rejectedTurn({ message: KO_MESSAGE, files: tooManyFiles(), language: 'ja' } as Partial<WSMessage>))
            .toBe(`ファイルは最大${files}個まで添付できます。`);
        expect(await rejectedTurn({ message: 'What is in these files?', files: tooManyFiles() } as Partial<WSMessage>))
            .toBe(`You can attach up to ${files} files.`);
    });

    it('빈 메시지(화면 ja)·현재 턴 이미지 초과(화면 zh)·history 이미지 형식 오류(화면 de)', async () => {
        expect(await rejectedTurn({ message: '', uiLanguage: 'ja' })).toBe('メッセージを入力してください。');
        const img = 'data:image/png;base64,AAAA';
        const images = Array.from({ length: FILE_ATTACH_LIMITS.MAX_IMAGES + 1 }, () => img);
        expect(await rejectedTurn({ message: KO_MESSAGE, images, uiLanguage: 'zh' })).toBe(`最多可附加${FILE_ATTACH_LIMITS.MAX_IMAGES}张图片。`);
        const history = [{ role: 'user', content: '그림', images: [1] }] as unknown as WSMessage['history'];
        expect(await rejectedTurn({ message: KO_MESSAGE, history, uiLanguage: 'de' })).toBe('Das Bildformat ist ungültig.');
    });

    // WS 는 입력을 스키마로 검증하지 않는다 — 문자열이 아닌 message 는 빈 메시지로 보고 거절 안내를 낸다.
    // 화면·설정 언어가 둘 다 없으면 빈 글의 감지 결과(en)가 되므로 기대 문구는 화면 언어로 고정한다
    it.each([
        ['숫자', 123],
        ['객체', { text: 'hi' }],
        ['배열', ['hi']],
    ])('message 가 문자열이 아니어도(%s) 예외 없이 거절 안내가 나간다', async (_label, message) => {
        const turn = (extra: Record<string, unknown>) => rejectedTurn({ message, ...extra } as unknown as Partial<WSMessage>);
        expect(await turn({ uiLanguage: 'en' })).toBe('Please enter a message.');
        expect(await turn({ uiLanguage: 'ko' })).toBe('메시지를 입력해 주세요.');
        // 자리표시자가 있는 거절(현재 턴 이미지 초과)도 같다
        const images = Array.from({ length: FILE_ATTACH_LIMITS.MAX_IMAGES + 1 }, () => 'data:image/png;base64,AAAA');
        expect(await turn({ images, uiLanguage: 'en' })).toBe(`You can attach up to ${FILE_ATTACH_LIMITS.MAX_IMAGES} images.`);
        // 화면 언어가 없으면 대화에서 말이 드러난 사용자 메시지의 언어
        expect(await turn({ history: [{ role: 'user', content: KO_MESSAGE }] })).toBe('메시지를 입력해 주세요.');
    });

    it('문자열이 아닌 message 에 유효한 이미지가 붙으면 "빈 글 + 이미지" 요청과 같게 처리 경로로 들어간다', async () => {
        const images = ['data:image/png;base64,AAAA'];
        const emptyText = await failTurn({ message: '', images });
        savedAssistant.mockReset(); // failTurn 은 한 턴에 저장 1회를 단언한다
        const nonString = await failTurn({ message: 123, images } as unknown as Partial<WSMessage>);
        expect(nonString.params.message).toBe('');
        expect(nonString.params.originalMessage).toBe('');
        expect([nonString.params.message, nonString.params.originalMessage, nonString.params.images])
            .toEqual([emptyText.params.message, emptyText.params.originalMessage, emptyText.params.images]);
    });

    // 설정 언어(language)는 입구에서 지원 언어 코드로 거른다(normalizeLanguagePreference) — 프로토타입 키는 language 를
    // 안 보낸 요청과 같은 안내(메시지 감지 언어)로 나간다. 종전(입구 정규화 전)엔 맵의 모르는 키처럼 en 문구였다
    it.each(['toString', 'constructor', '__proto__'])('설정 언어가 프로토타입 키(%s)여도 거절 안내는 language 를 안 보낸 요청과 같다', async (language) => {
        expect(await rejectedTurn({ message: KO_MESSAGE, files: tooManyFiles(), language } as Partial<WSMessage>))
            .toBe(`파일은 최대 ${files}개까지 첨부할 수 있어요.`);
        expect(await rejectedTurn({ message: '', language } as Partial<WSMessage>)).toBe('Please enter a message.'); // 빈 글은 감지 폴백(en) — language 없음과 같다
        // 답변 언어를 정한 뒤의 거절 — 채팅 모드(add-on) 첨부 거절, 일일 한도({limit} 자리)
        const mode = getChatModes().find((m) => m.inputPolicy.rejectFileAttachmentsMessages);
        expect(mode).toBeDefined();
        const modeTurn = { message: KO_MESSAGE, modes: { [mode!.id]: true }, files: [{ name: 'a.txt', content: 'hello' }] } as Partial<WSMessage>;
        expect(await rejectedTurn({ ...modeTurn, language } as Partial<WSMessage>)).toBe(mode!.inputPolicy.rejectFileAttachmentsMessages!.ko);
        rateLimited.mockReturnValue({ limit: 20 });
        expect(await rejectedTurn({ message: KO_MESSAGE, language } as Partial<WSMessage>)).toBe(requestErrorMessage('ko', 'dailyChatLimit', { limit: 20 }));
    });

    it('첨부를 거절하는 채팅 모드(add-on)의 거절 안내도 오류 안내 언어 — 화면 언어 없으면 답변 언어', async () => {
        const mode = getChatModes().find((m) => m.inputPolicy.rejectFileAttachmentsMessages);
        expect(mode).toBeDefined();
        const messages = mode!.inputPolicy.rejectFileAttachmentsMessages!;
        const turn = (extra: Partial<WSMessage>) => rejectedTurn({
            message: KO_MESSAGE, modes: { [mode!.id]: true }, files: [{ name: 'a.txt', content: 'hello' }], ...extra,
        } as Partial<WSMessage>);
        expect(await turn({ uiLanguage: 'en' })).toBe(messages.en);
        expect(await turn({})).toBe(messages.ko);
    });

    it.each([
        ['화면 en', { uiLanguage: 'en' }, 'You have reached the daily chat limit (20 per day).'],
        ['화면 언어 없음(한국어 메시지)', {}, '하루 채팅 한도(20회)를 넘었어요.'],
    ])('일일 채팅 한도 초과 — %s', async (_label, extra, expected) => {
        rateLimited.mockReturnValue({ limit: 20 });
        expect(await rejectedTurn({ message: KO_MESSAGE, ...extra } as Partial<WSMessage>)).toBe(expected);
    });
});
