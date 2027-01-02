/**
 * 길이로 끝난 답 — 상한(llm/call-limits)이나 상류의 출력 한도에 닿아 끝난 턴. 받은 글은 그대로 쓰고, 왜 끝났는지 답 끝에 알린다. 이어 쓰지 않는다.
 *
 * @module services/chat-service/output-limit
 */
import { MarkdownCodeTracker } from '@openmake/config';
import type { ChatStreamResult } from '../../providers/i-provider';
import type { CallEnd } from '../../llm/call-limits';
import { hasOpenArtifact, stripArtifactMarkup } from '../../llm/artifact-parser';
import { FALLBACK_REASONING_ONLY_NOTICE } from '../../llm/reasoning-only-recovery';
import { getOutputLimitNotice } from '../../prompts/chat-output-limit';

/** PURE: 이 호출이 길이로 끝났으면 그 까닭 */
export function limitEndOf(result: ChatStreamResult): CallEnd | null {
    if (result.finishReason === 'aborted') return null;
    if (result.usage?.ended_by) return result.usage.ended_by;
    return [result.finishReason, result.upstreamFinishReason, result.usage?.finish_reason].includes('length') ? 'length' : null;
}

/**
 * PURE: 길이로 끝난 호출에서 다 쓰지 못한 도구 호출을 뺀다 — 인자가 깨졌거나 비어 있다. 여러 호출을 함께 쓰다 끝나면 앞의 호출도 이름만 있을 수 있다.
 * 인자 없는 호출과 가릴 수 없어 빈 인자는 차례와 상관없이 뺀다(chat/tool-conversation 의 dropIncompleteCalls 와 같다).
 */
export function dropUnfinishedCalls(result: ChatStreamResult): ChatStreamResult {
    const calls = result.toolCalls;
    if (!calls?.length || !limitEndOf(result)) return result;
    const empty = (args: unknown): boolean => !args || (typeof args === 'object' && Object.keys(args).length === 0);
    const kept = calls.filter((c) => !c.argumentsInvalid && !empty(c.args));
    return kept.length === calls.length ? result : { ...result, toolCalls: kept, ...(kept.length === 0 && { finishReason: 'length' as const }) };
}

/** PURE: 쓰다 만 코드 블록을 닫는 글 */
function fenceClosing(content: string): string {
    const code = new MarkdownCodeTracker();
    code.advance(content, 0, content.length);
    code.finish();
    const marker = code.openFenceStart === null ? null : /`{3,}|~{3,}/.exec(content.slice(code.openFenceStart));
    return marker ? `\n${marker[0]}` : '';
}

/**
 * PURE: 길이로 끝난 답 뒤에 붙일 글 — 쓰다 만 산출물이나 코드 블록을 닫고 까닭을 알린다. 파서가 이미 알렸으면 비어 있다.
 * 닫지 않으면 안내가 그 안으로 들어가고 산출물은 저장되지 않는다. 닫은 산출물은 완성되지 않았다고 함께 알린다.
 */
export function limitEnding(content: string, end: CallEnd, langCode: string | undefined): string {
    if (content.endsWith(FALLBACK_REASONING_ONLY_NOTICE)) return '';
    const cutArtifact = hasOpenArtifact(content);
    const closing = cutArtifact ? '\n</artifact>' : fenceClosing(stripArtifactMarkup(content).content);
    return `${closing}${content.trim() ? '\n\n' : ''}${getOutputLimitNotice(end, langCode, cutArtifact)}`;
}
