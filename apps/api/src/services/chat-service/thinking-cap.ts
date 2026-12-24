/**
 * 추론만 이어지는 호출의 상한 — 본문도 도구 호출도 없이 추론 글자만 쌓이면 그 호출을 끊는다.
 *
 * 무응답 감시(providers/stream-stall-watchdog)는 청크가 올 때마다 다시 재므로, 추론을 끝없이 흘리는 모델은 잡지 못한다
 * (운영: 추론 2만 7천 자·3분 37초 동안 화면에 답이 없었다). 끊은 호출은 본문 없이 끝난 턴과 같게 만들어 기존 빈 응답 복구
 * (external-provider — 도구를 끈 재요청 1회)에 넘긴다. 추론은 답변으로 올리지 않는다(llm/reasoning-only-recovery 와 같은 규칙).
 *
 * @module services/chat-service/thinking-cap
 */
import type { ChatStreamResult } from '../../providers/i-provider';
import { CHAT_THINKING_ONLY } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';

const logger = createLogger('ThinkingCap');

export interface ThinkingCap {
    /** 공급자에 넘길 신호 — 상한을 넘거나 사용자가 중단하면 끊긴다 */
    signal: AbortSignal | undefined;
    /** 추론 조각이 왔다 */
    onThinking(chunk: string): void;
    /** 본문이나 도구 호출이 시작됐다 — 이 호출은 더 세지 않는다 */
    onOutput(): void;
    /** 이 상한이 끊은 호출이면 본문 없이 끝난 결과, 아니면 null(사용자 중단 포함) */
    cut(): ChatStreamResult | null;
}

/** thinkingRequested — 사용자가 추론을 켠 턴은 더 오래 기다린다. 0 이하 상한은 끔. */
export function createThinkingCap(p: { thinkingRequested: boolean; model: string; callerSignal?: AbortSignal }): ThinkingCap {
    const max = p.thinkingRequested ? CHAT_THINKING_ONLY.MAX_CHARS_REQUESTED : CHAT_THINKING_ONLY.MAX_CHARS;
    const controller = new AbortController();
    const startedAt = Date.now();
    let thinking = '';
    let outputStarted = false;
    let tripped = false;
    return {
        signal: max <= 0 ? p.callerSignal : p.callerSignal ? AbortSignal.any([p.callerSignal, controller.signal]) : controller.signal,
        onThinking(chunk) {
            if (max <= 0 || outputStarted || tripped) return;
            thinking += chunk;
            if (thinking.length < max) return;
            tripped = true;
            logger.warn(`[ThinkingCap] 본문 없이 추론만 ${thinking.length}자(상한 ${max}자, ${Date.now() - startedAt}ms) — 호출을 끊고 답변을 다시 요청 (model=${p.model})`);
            controller.abort();
        },
        onOutput() { outputStarted = true; },
        cut: () => (tripped && p.callerSignal?.aborted !== true ? { content: '', thinking, toolCalls: [], usage: {}, finishReason: 'stop' } : null),
    };
}
