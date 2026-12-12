/**
 * 다시 연 대화의 👍/👎(시안 D10) — 이력 응답의 답마다 요청한 사용자가 남긴 마지막 신호를 싣는다.
 * 따로 묻는 요청을 만들지 않는다(`/api/chat/*` 속도 제한이 GET 도 센다) — 이력 조회 한 번에 한 질의를 더한다.
 *
 * 피드백은 답의 스트림 messageId(= conversation_messages.client_message_id)로 저장된다(routes/chat-feedback).
 * 잇지 못하는 경우(필드를 싣지 않는다):
 *  - client_message_id 없이 저장된 답 — REST · OpenAI 호환 경로, 분기(clone)로 복사한 답
 *  - 손님이 남긴 피드백 — message_feedback.user_id 가 비어 누구 것인지 모른다
 * 조회가 실패해도 이력은 그대로 준다(피드백 표시만 빠진다).
 */
import { getPool } from './models/unified-database';
import { FeedbackRepository } from './repositories/feedback-repository';
import type { ConversationMessage } from './conversation-types';
import { createLogger } from '../utils/logger';

const logger = createLogger('MessageFeedbackHistory');

/** 피드백 행의 user_id 와 같은 값 — 저장(routes/chat-feedback)과 조회가 같은 규칙을 쓴다 */
export function feedbackUserIdOf(user: { id?: string | number; userId?: string } | undefined | null): string | undefined {
    if (!user) return undefined;
    return String(user.userId ?? user.id ?? '') || undefined;
}

export async function attachOwnFeedback(
    messages: ConversationMessage[],
    sessionId: string,
    userId: string | undefined,
): Promise<ConversationMessage[]> {
    if (!userId || !messages.some((m) => m.clientMessageId)) return messages;
    try {
        const signals = await new FeedbackRepository(getPool()).getLatestThumbsBySession(sessionId, userId);
        if (signals.size === 0) return messages;
        return messages.map((m) => {
            const feedback = m.clientMessageId ? signals.get(m.clientMessageId) : undefined;
            return feedback ? { ...m, feedback } : m;
        });
    } catch (e) {
        logger.warn(`이력의 피드백 조회 실패(표시만 빠진다): ${e instanceof Error ? e.message : String(e)}`);
        return messages;
    }
}
