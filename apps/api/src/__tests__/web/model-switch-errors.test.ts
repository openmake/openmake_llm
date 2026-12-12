/**
 * 오류 안내의 "다른 모델로"(시안 L14) 표(apps/web/lib/constants/model-switch-errors.ts) — 서버가 보내는 errorType 과 맞는가.
 * 제공자 오류는 ProviderErrorCode 의 소문자로 온다(sockets/ws-chat-errors). 서버 코드는 모두 "보인다" · "보이지 않는다" 중 한 곳에
 * 있어야 한다 — 새 코드가 생기면 이 시험이 실패해 어느 쪽인지 고르게 한다. 사용량 한도 · 입력 초과에는 보이지 않는다.
 */
// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
import { PROVIDER_ERROR_HTTP_STATUS, ProviderError, type ProviderErrorCode } from '../../providers/provider-errors';
import { sendChatError } from '../../sockets/ws-chat-errors';

const lib = require('../../../../web/lib/constants/model-switch-errors') as {
    MODEL_SWITCH_ERROR_TYPES: readonly string[];
    MODEL_SWITCH_EXCLUDED_ERROR_TYPES: readonly string[];
    canSwitchModelFor: (errorType: string | undefined) => boolean;
};

const PROVIDER_CODES = Object.keys(PROVIDER_ERROR_HTTP_STATUS) as ProviderErrorCode[];
const wire = (code: string) => code.toLowerCase();

describe('web model-switch-errors', () => {
    it('서버의 제공자 오류 코드는 모두 두 표 중 정확히 한 곳에 있다', () => {
        for (const code of PROVIDER_CODES) {
            const inSwitch = lib.MODEL_SWITCH_ERROR_TYPES.includes(wire(code));
            const inExcluded = lib.MODEL_SWITCH_EXCLUDED_ERROR_TYPES.includes(wire(code));
            expect({ code, classified: inSwitch !== inExcluded }).toEqual({ code, classified: true });
        }
    });

    it('"보인다" 표는 서버가 실제로 보내는 제공자 오류 값만 담는다', () => {
        const known = new Set(PROVIDER_CODES.map(wire));
        for (const t of lib.MODEL_SWITCH_ERROR_TYPES) expect(known.has(t)).toBe(true);
    });

    it('사용량 한도 · 입력 초과 · 사용량 저장소 장애 · 손님 제한에는 보이지 않는다', () => {
        for (const t of ['quota_exceeded', 'context_too_large', 'quota_unavailable', 'guest_not_allowed', undefined, '']) {
            expect(lib.canSwitchModelFor(t)).toBe(false);
        }
        for (const t of ['upstream_error', 'upstream_timeout', 'insufficient_credit', 'model_access_restricted', 'model_not_found', 'missing_api_key']) {
            expect(lib.canSwitchModelFor(t)).toBe(true);
        }
    });

    it('서버 오류 이벤트의 errorType 이 표의 값과 같은 꼴이다(ProviderError → 소문자 코드)', () => {
        const out = jest.fn();
        const log = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
        sendChatError(new ProviderError('UPSTREAM_TIMEOUT', 'no chunk'), {
            out, log, userLang: 'ko', validSessionId: undefined, message: 'q', authenticatedUserId: null,
            selectedModel: 'm', tokenCount: 0, partialAssistantResponse: '',
        });
        const sent = out.mock.calls[0][0] as { type: string; errorType?: string };
        expect(sent).toEqual(expect.objectContaining({ type: 'error', errorType: 'upstream_timeout' }));
        expect(lib.canSwitchModelFor(sent.errorType)).toBe(true);
    });
});
