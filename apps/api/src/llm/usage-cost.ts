/**
 * 응답 usage 의 공급자 확정 비용을 micros 로 읽는다 — OpenAI 호환 `usage.cost`(USD, OpenRouter 등).
 * 채팅 경로(providers/openai-compat-provider)와 역할 경로(llm/stream-parser)가 같은 해석을 쓴다.
 *
 * 유한한 0 이상 숫자만 받는다. 그 밖(없음·문자열·음수·NaN·무한)은 undefined — 비용을 꾸미지 않고 원장이 단가로 매기게 둔다.
 * 1 USD = 1,000,000 micros, 반올림.
 *
 * @module llm/usage-cost
 */
export function readUsageCostMicros(usage: unknown): number | undefined {
    if (typeof usage !== 'object' || usage === null) return undefined;
    const c = (usage as { cost?: unknown }).cost;
    return typeof c === 'number' && Number.isFinite(c) && c >= 0 ? Math.round(c * 1_000_000) : undefined;
}
