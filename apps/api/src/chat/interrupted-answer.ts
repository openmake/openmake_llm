/**
 * 끝까지 받지 못하고 중단된 턴의 답 저장 — 사용자가 멈췄거나, 같은 사용자의 새 요청이 진행 중인 생성을 대체했거나, 연결이 끊겼거나,
 * 모델이 조용해 앱이 끊었다.
 *
 * 종전에는 사용자 메시지만 남고 답 행이 없어서, 다시 연 대화에 답 없는 질문이 남고 왜 비었는지 알 수 없었다.
 * 그때까지 답으로 확인된 글(없으면 빈 값)과 "중단됨" 상태(conversation_messages.interrupted)를 남긴다.
 * 추론은 끝난 답과 같이 따로 저장하고 본문으로 올리지 않는다. 본문이 빈 답은 다음 턴 이력에 싣지 않는다(external-messages).
 *
 * @module chat/interrupted-answer
 */
import { stripArtifactMarkup } from '../llm/artifact-parser';
import { mentionsReasoningTag } from '../llm/reasoning-trace';
import { ProviderError } from '../providers/provider-errors';
import { saveAssistantMessage } from './request-persistence';
import { createLogger } from '../utils/logger';

const log = createLogger('InterruptedAnswer');

/**
 * PURE: 끊긴 답에서 저장할 글 — 받은 토큰에 섞인 `<artifact …>` 마크업만 걷은 받은 글 그대로다.
 * 추론 태그가 어디에든 있으면 빈 값이다. 어디까지 추론인지 끊긴 글로는 확정할 수 없어 답으로 남기지 않는다.
 */
export function visiblePartialAnswer(streamed: string): string {
    if (mentionsReasoningTag(streamed)) return '';
    const { content, artifactIds } = stripArtifactMarkup(streamed);
    const visible = artifactIds.length > 0 ? content.trimEnd() : content;
    return visible.trim() ? visible : '';
}

/** PURE: 모델이 조용해 앱이 끊은 턴인가 — 답은 여기서 "중단됨" 으로 저장하므로, 오류로 끝난 답을 저장하는 쪽은 건너뛴다 */
export function endedByStall(error: unknown): boolean {
    return error instanceof ProviderError && error.code === 'UPSTREAM_TIMEOUT';
}

export interface InterruptibleTurn {
    /** 화면으로 보낸 답 조각 */
    onToken(token: string): void;
    /** 이 턴의 모델 호출에 추론이 있었다(켜고 불렀거나, 추론 필드나 태그가 왔다) — 끊기면 본문을 저장하지 않는다 */
    onReasoning(): void;
    /** 중단된 턴이면(`error` 가 무응답으로 끊긴 것이어도) 지금까지의 답을 저장한다. 중단이 아니면 아무것도 하지 않는다. 저장 실패는 중단 처리를 막지 않는다. */
    saveIfInterrupted(p: {
        sessionId: string;
        userId: string;
        model: string;
        persistContent: boolean;
        startedAt: number;
        thinking?: string;
        agentId?: string;
        clientMessageId?: string;
        error?: unknown;
    }): Promise<void>;
}

export function trackInterruptibleTurn(signal: AbortSignal | undefined): InterruptibleTurn {
    let streamed = '';
    let reasoned = false;
    // 저장 시각은 중단된 때다 — 공급자가 늦게 멈춰도 대체한 새 요청의 사용자 메시지보다 앞에 놓인다(이력은 created_at 순)
    let interruptedAt: Date | undefined;
    signal?.addEventListener('abort', () => { interruptedAt = new Date(); }, { once: true });
    return {
        onToken(token) { streamed += token; },
        onReasoning() { reasoned = true; },
        async saveIfInterrupted(p) {
            if (!signal?.aborted && !endedByStall(p.error)) return;
            const at = interruptedAt ?? new Date();
            try {
                await saveAssistantMessage(
                    p.sessionId, p.userId, reasoned ? '' : visiblePartialAnswer(streamed), p.model, Math.max(0, at.getTime() - p.startedAt), p.persistContent, p.thinking || undefined,
                    { agentId: p.agentId, clientMessageId: p.clientMessageId, interruptedAt: at },
                );
            } catch (e) {
                log.warn(`중단된 답 저장 실패: ${e instanceof Error ? e.message : String(e)}`);
            }
        },
    };
}
