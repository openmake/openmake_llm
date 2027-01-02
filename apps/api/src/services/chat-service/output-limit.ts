/**
 * 길이로 끝난 답 — 상한(llm/call-limits)이나 상류의 출력 한도에 닿아 끝난 턴. 받은 글은 그대로 쓰고, 왜 끝났는지 답 끝에 알린다. 이어 쓰지 않는다.
 *
 * @module services/chat-service/output-limit
 */
import type { ChatStreamResult } from '../../providers/i-provider';
import type { CallEnd } from '../../llm/call-limits';
import { extractedArtifactInfos, openedArtifactInfos, stripArtifactMarkup } from '../../llm/artifact-parser';
import { FALLBACK_REASONING_ONLY_NOTICE } from '../../llm/reasoning-only-recovery';
import { getOutputLimitNotice } from '../../prompts/chat-output-limit';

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

/** PURE: 쓰다 만 산출물이나 코드 블록을 닫는 글 — 닫지 않으면 뒤에 붙는 안내가 그 안으로 들어가고, 산출물은 저장되지 않는다 */
function closingOf(content: string): string {
    if (openedArtifactInfos(content).length > extractedArtifactInfos(content).length) return '\n</artifact>';
    let open = '';
    for (const line of stripArtifactMarkup(content).content.split('\n')) {
        const [, marker, rest] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
        if (!marker) continue;
        if (!open) open = marker;
        else if (marker.startsWith(open) && !rest.trim()) open = '';
    }
    return open && `\n${open}`;
}

/** PURE: 길이로 끝난 답 뒤에 붙일 글 — 쓰다 만 블록을 닫고 까닭을 알린다. 파서가 이미 알렸으면 비어 있다 */
export function limitEnding(content: string, end: CallEnd, langCode: string | undefined): string {
    if (content.endsWith(FALLBACK_REASONING_ONLY_NOTICE)) return '';
    return `${closingOf(content)}${content.trim() ? '\n\n' : ''}${getOutputLimitNotice(end, langCode)}`;
}
