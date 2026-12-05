/**
 * 채팅 모드 확장점 — 요청에서 모드를 모으는 규칙과 우선순위. 실제 모드 구성(addon-host)으로 검증한다.
 */
import { chatRequestSchema } from '../../../schemas/chat.schema';
import { __setChatModesForTest, collectActiveModes, getChatModes, resolveActiveMode, DEFAULT_INPUT_POLICY } from '../chat-modes';

/** 없앤 요청 필드(모드별 불리언) — 모드는 modes[<id>] 로만 켠다 */
const REMOVED_FLAGS = { discussionMode: true, deepResearchMode: true };

afterEach(() => __setChatModesForTest(null));

describe('collectActiveModes', () => {
    it('modes 에서 true 인 모드만 켠다', () => {
        expect(getChatModes().length).toBeGreaterThanOrEqual(2);
        for (const mode of getChatModes()) {
            expect(collectActiveModes({ modes: { [mode.id]: true } })).toEqual({ [mode.id]: true });
            expect(collectActiveModes({ modes: { [mode.id]: false } })).toBeUndefined();
        }
    });

    it('등록되지 않은 모드 id 와 불리언이 아닌 값은 버린다', () => {
        const mode = getChatModes()[0];
        expect(collectActiveModes({ modes: { 'unknown-mode': true } })).toBeUndefined();
        expect(collectActiveModes({ modes: { [mode.id]: 'true' } })).toBeUndefined();
        expect(collectActiveModes({ modes: 'x' })).toBeUndefined();
        expect(collectActiveModes({})).toBeUndefined();
    });

    it('없앤 불리언 필드는 모드를 켜지도, modes 의 결과를 바꾸지도 않는다 (WS·REST)', () => {
        const restMode = getChatModes().find((m) => m.availableOverRest)!;
        for (const transport of ['ws', 'rest'] as const) {
            expect(collectActiveModes({ ...REMOVED_FLAGS }, transport)).toBeUndefined();
            expect(collectActiveModes({ ...REMOVED_FLAGS, modes: { [restMode.id]: true } }, transport)).toEqual({ [restMode.id]: true });
        }
    });

    it('REST 요청 스키마는 없앤 불리언 필드를 버리고 modes 는 남긴다 (400 이 아니다)', () => {
        const restMode = getChatModes().find((m) => m.availableOverRest)!;
        const parsed = chatRequestSchema.parse({ message: 'hi', modes: { [restMode.id]: true }, ...REMOVED_FLAGS }) as Record<string, unknown>;
        expect(parsed.modes).toEqual({ [restMode.id]: true });
        for (const flag of Object.keys(REMOVED_FLAGS)) expect(parsed).not.toHaveProperty(flag);
    });

    it('REST 에서는 REST 가용 모드만 받는다', () => {
        const restModes = getChatModes().filter((m) => m.availableOverRest);
        const wsOnly = getChatModes().filter((m) => !m.availableOverRest);
        expect(restModes.length).toBeGreaterThan(0);
        expect(wsOnly.length).toBeGreaterThan(0);
        for (const mode of restModes) expect(collectActiveModes({ modes: { [mode.id]: true } }, 'rest')).toEqual({ [mode.id]: true });
        for (const mode of wsOnly) expect(collectActiveModes({ modes: { [mode.id]: true } }, 'rest')).toBeUndefined();
    });

    it('모드가 0개면(add-on 전부 꺼짐) modes 로도 켜지지 않는다', () => {
        const all = Object.fromEntries(getChatModes().map((m) => [m.id, true]));
        __setChatModesForTest([]);
        expect(collectActiveModes({ modes: all })).toBeUndefined();
    });
});

describe('resolveActiveMode', () => {
    it('여러 모드가 켜져 오면 등록 순서상 첫 모드가 턴을 가져간다', () => {
        const [first, second] = getChatModes();
        expect(resolveActiveMode({ [second.id]: true, [first.id]: true })?.id).toBe(first.id);
        expect(resolveActiveMode({ [second.id]: true })?.id).toBe(second.id);
        expect(resolveActiveMode(undefined)).toBeUndefined();
    });
});

describe('입력 정책', () => {
    it('일반 채팅은 전처리를 전부 하고, 모든 모드는 PDF vision 주입을 끈다', () => {
        expect(DEFAULT_INPUT_POLICY).toEqual({ pdfVision: true, urlPreanalysis: true, reuseAttachContext: true });
        for (const mode of getChatModes()) expect(mode.inputPolicy.pdfVision).toBe(false);
    });

    it('첨부를 거절하는 모드는 URL 사전 분석·첨부 재주입도 끈다 (첨부 컨텍스트를 소비하지 않는 모드)', () => {
        const rejecting = getChatModes().filter((m) => m.inputPolicy.rejectFileAttachmentsMessages);
        expect(rejecting.length).toBeGreaterThan(0);
        for (const mode of rejecting) {
            expect(mode.inputPolicy.urlPreanalysis).toBe(false);
            expect(mode.inputPolicy.reuseAttachContext).toBe(false);
        }
    });
});
