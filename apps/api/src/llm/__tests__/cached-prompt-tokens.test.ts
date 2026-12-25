/**
 * usage 에서 캐시 적중(cached) 프롬프트 토큰 읽기 — OpenAI·vLLM / Responses 형식.
 * 서버가 값을 주지 않으면 undefined 다(0 으로 꾸미지 않는다 — "안 줌"과 "적중 0"을 구분).
 */
import { readCachedPromptTokens } from '../cached-prompt-tokens';

describe('readCachedPromptTokens', () => {
    it('OpenAI·vLLM 형식 — prompt_tokens_details.cached_tokens', () => {
        expect(readCachedPromptTokens({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 64 } })).toBe(64);
    });

    it('Responses 형식 — input_tokens_details.cached_tokens', () => {
        expect(readCachedPromptTokens({ input_tokens: 100, input_tokens_details: { cached_tokens: 32 } })).toBe(32);
    });

    it('Anthropic 형식만 오면 안 준 것으로 본다 — 입력 밖에서 센 값이라 입력 중 적중분이 아니다', () => {
        expect(readCachedPromptTokens({ prompt_tokens: 100, cache_read_input_tokens: 5000, cache_creation_input_tokens: 20 })).toBeUndefined();
        expect(readCachedPromptTokens({ input_tokens: 100, cache_read_input_tokens: 80 })).toBeUndefined();
    });

    it('그 호출의 입력보다 많으면 입력까지만', () => {
        expect(readCachedPromptTokens({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 5000 } })).toBe(100);
        expect(readCachedPromptTokens({ input_tokens: 100, input_tokens_details: { cached_tokens: 5000 } })).toBe(100);
    });

    it('서버가 준 0 은 0 으로 둔다(적중 0)', () => {
        expect(readCachedPromptTokens({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } })).toBe(0);
    });

    it('값이 없으면 undefined — 필드 없음·null·숫자가 아닌 값·음수', () => {
        expect(readCachedPromptTokens({ prompt_tokens: 100, completion_tokens: 1 })).toBeUndefined();
        expect(readCachedPromptTokens({ prompt_tokens: 100, prompt_tokens_details: null })).toBeUndefined();
        expect(readCachedPromptTokens({ prompt_tokens_details: { cached_tokens: null } })).toBeUndefined();
        expect(readCachedPromptTokens({ prompt_tokens_details: { cached_tokens: '12' } })).toBeUndefined();
        expect(readCachedPromptTokens({ cache_read_input_tokens: -1 })).toBeUndefined();
        expect(readCachedPromptTokens(undefined)).toBeUndefined();
        expect(readCachedPromptTokens(null)).toBeUndefined();
    });

    it('두 형식이 함께 오면 입력에 더해 둔 응답만 읽는다 — LiteLLM 1.114.2 가 실제로 내는 두 모양', () => {
        // Anthropic 을 직접 부른 응답: 입력에 적중분을 더하고 새 입력을 text_tokens 로 적는다
        const direct = { prompt_tokens: 5120, prompt_tokens_details: { cached_tokens: 5000, text_tokens: 100, cache_creation_tokens: 20 }, cache_read_input_tokens: 5000, cache_creation_input_tokens: 20 };
        expect(readCachedPromptTokens(direct)).toBe(5000);
        // OpenAI 호환 상류가 cache_read_input_tokens 를 준 응답: 옮겨 적기만 하고 입력에 더하지 않는다
        expect(readCachedPromptTokens({ prompt_tokens: 6000, prompt_tokens_details: { cached_tokens: 5000 }, cache_read_input_tokens: 5000 })).toBeUndefined();
        // 적중이 없으면 어느 쪽이든 같다
        expect(readCachedPromptTokens({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 0 }, cache_read_input_tokens: 0 })).toBe(0);
    });
});
