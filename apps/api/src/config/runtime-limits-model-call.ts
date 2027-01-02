/**
 * 런타임 제한값 — 모델을 한 번 부를 때의 상한. 부르는 곳이 따로 정하지 않아도 모든 호출에 걸린다(llm/call-limits).
 *
 * @module config/runtime-limits-model-call
 */
const limit = (raw: string | undefined, fallback: number): number => {
    const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
};

/** 되풀이 검사가 볼 수 있는 가장 짧은 길이 — 더 작게 정하면 이 값으로 본다(짧은 표나 목록을 되풀이로 보지 않게) */
const MIN_REPETITION_CHARS = 1_000;
const repetition = limit(process.env.LLM_CALL_REPETITION_CHARS, 24_000);

/** 0 이면 그 상한을 끈다. 모델 자체의 한도, 부른 쪽이 정한 값, 무응답 감시는 그대로 남는다 */
export const MODEL_CALL_LIMITS = {
    /** 출력 토큰 — 추론을 포함한다(상류가 둘을 나눠 재지 않는다). 정상으로 끝난 가장 긴 호출은 30,580 토큰이었다. LLM_CALL_MAX_OUTPUT_TOKENS */
    MAX_OUTPUT_TOKENS: limit(process.env.LLM_CALL_MAX_OUTPUT_TOKENS, 40_000),
    /** 부른 때부터의 시간(ms) — 조각이 오고 있어도 끝난다. 정상으로 끝난 가장 긴 호출은 948초였다. LLM_CALL_MAX_MS */
    MAX_MS: limit(process.env.LLM_CALL_MAX_MS, 20 * 60 * 1000),
    /** 받은 글의 끝이 이만큼 똑같은 토막의 되풀이면 끝낸다(글자 수, 통로마다 따로 본다). LLM_CALL_REPETITION_CHARS */
    REPETITION_CHARS: repetition > 0 ? Math.max(repetition, MIN_REPETITION_CHARS) : 0,
    /** 되풀이로 보는 토막의 가장 긴 길이 — 위 길이 안에 네 번은 들어가야 한다 */
    REPETITION_MAX_PERIOD_CHARS: 6_000,
};
