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

/** 글이 온 통로 */
export type DeltaChannel = 'reasoning' | 'content' | 'tool';

/** PURE: 통로마다의 글 — 도구는 이름과 인자다 */
export function deltaParts(delta: StreamDelta | undefined): Record<DeltaChannel, string> {
    return {
        reasoning: delta?.reasoning ?? delta?.reasoning_content ?? '',
        content: delta?.content ?? '',
        tool: (delta?.tool_calls ?? []).map((c) => (c.function?.name ?? '') + (c.function?.arguments ?? '')).join(''),
    };
}
