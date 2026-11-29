import { summarizeProviderError } from '../provider-error-summary';
import { PROVIDER_ERROR_REASON_MAX_CHARS } from '../../config/provider-error-display';

describe('summarizeProviderError', () => {
    it('실측 원문: 상태 코드가 끝까지 남고 게이트웨이 표시는 빠진다', () => {
        expect(summarizeProviderError(
            "OpenAI 호환 인증 실패: 403 litellm.APIError: APIError: OpenAIException - Error code: 403\n\nLiteLLM: model group 'hasa/no-such' failed with the error above. No fallback was attempted.\n",
        )).toBe('OpenAI 호환 인증 실패: 403 Error code: 403');
    });

    it.each([
        ['litellm.BadRequestError: OpenAIException - bad input', 'bad input'],
        ['litellm.RateLimitError: RateLimitError: OpenrouterException - slow down\nReceived Model Group=openrouter/x\nAvailable Model Group Fallbacks=None', 'slow down'],
        ['litellm.Timeout: Connection timed out', 'Connection timed out'],
        ['404 model not found', '404 model not found'],
    ])('%s', (input, expected) => expect(summarizeProviderError(input)).toBe(expected));

    it('표시뿐이면 원문을 남긴다 (빈 사유 금지)', () => {
        expect(summarizeProviderError('litellm.APIError: ')).toBe('litellm.APIError:');
    });

    it('상한을 넘으면 낱말 경계에서 끊고 … 로 알린다', () => {
        const out = summarizeProviderError('word '.repeat(300));
        expect(out.endsWith('word…')).toBe(true);
        expect(out.length).toBeLessThanOrEqual(PROVIDER_ERROR_REASON_MAX_CHARS + 1);
    });

    it('공백 없는 긴 글·이모지도 깨뜨리지 않는다', () => {
        const out = summarizeProviderError('😀'.repeat(PROVIDER_ERROR_REASON_MAX_CHARS + 5));
        expect(Array.from(out)).toHaveLength(PROVIDER_ERROR_REASON_MAX_CHARS + 1);
        expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    });

    it('자격증명은 자르기 전에 가린다', () => {
        const key = 'sk-' + 'a1B2c3D4'.repeat(6);
        const out = summarizeProviderError('x'.repeat(PROVIDER_ERROR_REASON_MAX_CHARS - 15) + ` ${key}`);
        expect(out).not.toContain('a1B2c3D4');
    });
});
