/**
 * 길이로 끝난 답 — 상한(llm/call-limits)이나 상류의 출력 한도에 닿아 끝난 턴. 받은 글은 그대로 쓰고, 왜 끝났는지 답 끝에 알린다. 이어 쓰지 않는다.
 *
 * @module services/chat-service/output-limit
 */
import type { ChatStreamResult } from '../../providers/i-provider';
import type { CallEnd } from '../../llm/call-limits';

/** PURE: 이 호출이 길이로 끝났으면 그 까닭 */
export function limitEndOf(result: ChatStreamResult): CallEnd | null {
    if (result.finishReason === 'aborted') return null;
    if (result.usage?.ended_by) return result.usage.ended_by;
    return [result.finishReason, result.upstreamFinishReason, result.usage?.finish_reason].includes('length') ? 'length' : null;
}

/** PURE: 길이로 끝난 호출에서 다 쓰지 못한 도구 호출을 뺀다 — 인자가 깨졌거나, 마지막 호출의 인자가 비어 있다(쓰기 전에 끝났다) */
export function dropUnfinishedCalls(result: ChatStreamResult): ChatStreamResult {
    const calls = result.toolCalls;
    if (!calls?.length || !limitEndOf(result)) return result;
    const empty = (args: unknown): boolean => !args || (typeof args === 'object' && Object.keys(args).length === 0);
    const kept = calls.filter((c, i) => !c.argumentsInvalid && !(i === calls.length - 1 && empty(c.args)));
    return kept.length === calls.length ? result : { ...result, toolCalls: kept, ...(kept.length === 0 && { finishReason: 'length' as const }) };
}
