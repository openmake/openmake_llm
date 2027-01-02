/**
 * 스트림 조각 하나가 나른 글 — 화면에 내보내지 않는 것(도구 인자 등)도 센다.
 *
 * @module llm/stream-delta
 */
export interface StreamDelta {
    content?: string | null;
    reasoning?: string | null;
    reasoning_content?: string | null;
    tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
}

/** PURE: 추론, 본문, 도구 이름과 인자 */
export function deltaText(delta: StreamDelta | undefined): string {
    return (delta?.reasoning ?? delta?.reasoning_content ?? '') + (delta?.content ?? '')
        + (delta?.tool_calls ?? []).map((c) => (c.function?.name ?? '') + (c.function?.arguments ?? '')).join('');
}
