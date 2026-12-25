/**
 * usage 에서 캐시 적중(cached) 프롬프트 토큰을 읽는다 — provider 마다 자리가 다르다.
 *  - OpenAI·vLLM(chat completions): `prompt_tokens_details.cached_tokens`
 *    (vLLM 은 `--enable-prompt-tokens-details` 로 켜야 낸다)
 *  - OpenAI Responses: `input_tokens_details.cached_tokens`
 * 두 자리 모두 `prompt_tokens`(`input_tokens`)에 든 몫이라 입력보다 많을 수 없다 — 넘으면 입력까지만 본다.
 *
 * Anthropic 의 `cache_read_input_tokens` 만 온 응답은 "안 줌"으로 본다. 그 값은 입력 토큰 **밖에서** 세므로 입력 중 적중분으로 쓰면
 * 새 입력이 적중으로 바뀐다(적중률은 100% 를 넘고, 작업의 토큰 예산은 새 입력을 깎는다). 두 자리가 함께 오면(LiteLLM) 둘로 갈린다.
 *  - 게이트웨이가 Anthropic 을 직접 부른 응답은 적중분을 입력에 더해 두고, 새 입력을 `text_tokens` 로 따로 적는다 → 첫째 형식으로 읽는다.
 *  - 상류가 OpenAI 호환 주소로 `cache_read_input_tokens` 를 준 응답은 `cached_tokens` 로 옮겨 적기만 하고 입력에 더하지 않는다(1.114.2 에서 확인).
 *    `text_tokens` 가 없다 → 입력에 들었다고 볼 근거가 없으니 "안 줌"이다.
 *
 * 서버가 값을 주지 않으면 undefined 를 돌려준다. 0 으로 꾸미지 않는다 — "서버가 안 줌"과 "적중 0"은 다른 사실이다.
 */
function tokenCount(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function cachedOf(details: unknown): number | undefined {
    if (typeof details !== 'object' || details === null) return undefined;
    return tokenCount((details as { cached_tokens?: unknown }).cached_tokens);
}

function hasTextTokens(details: unknown): boolean {
    return typeof details === 'object' && details !== null && tokenCount((details as { text_tokens?: unknown }).text_tokens) !== undefined;
}

export function readCachedPromptTokens(usage: unknown): number | undefined {
    if (typeof usage !== 'object' || usage === null) return undefined;
    const u = usage as { prompt_tokens?: unknown; input_tokens?: unknown; prompt_tokens_details?: unknown; input_tokens_details?: unknown; cache_read_input_tokens?: unknown };
    if (tokenCount(u.cache_read_input_tokens) && !hasTextTokens(u.prompt_tokens_details)) return undefined;
    const cached = cachedOf(u.prompt_tokens_details) ?? cachedOf(u.input_tokens_details);
    return cached === undefined ? undefined : Math.min(cached, tokenCount(u.prompt_tokens) ?? tokenCount(u.input_tokens) ?? cached);
}
