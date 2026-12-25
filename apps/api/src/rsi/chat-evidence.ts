/**
 * 채팅 신호 → 증거. 실행 경로에서 부르므로 모두 기다리지 않고 던지지 않는다(evidence-ledger.recordEvidence).
 *
 * 질문·답변·도구 결과의 글은 어느 것도 싣지 않는다 — 오류 코드·도구 이름·오류 종류와, 원본을 찾을 요청·메시지 id 만 남긴다.
 *
 * @module rsi/chat-evidence
 */
import { getPool } from '../data/models/unified-database';
import { ConversationRepository } from '../data/repositories/conversation-repository';
import { RsiEvidenceRepository } from '../data/repositories/rsi-evidence-repository';
import type { ToolPolicyDenial } from '../tool-contract/types';
import { classifyToolError } from '../tool-contract/tool-error-classifier';
import { getRequestId, getRequestStartedAt } from '../utils/request-context';
import { recordEvidence } from './evidence-ledger';
import type { EvidenceEvent } from './evidence-types';

/** 채팅 전체를 가리키는 범위 */
export const CHAT_TASK_TYPE = 'chat';

/** 담당 에이전트를 알면 그 에이전트로, 모르면 채팅 전체로 범위를 잡는다 */
function chatScope(agentId: string | null | undefined): EvidenceEvent['scope'] {
    return agentId ? { type: 'agent', id: agentId } : { type: 'task_type', id: CHAT_TASK_TYPE };
}

export interface ChatTurnEnd {
    requestId: string;
    userId?: string;
    agentId?: string;
    model: string;
    status: 'ok' | 'error' | 'aborted';
    errorCode?: string | null;
    /** 재요청까지 본문 없이 추론만 나온 채 끝났다 */
    reasoningOnly?: boolean;
    toolTurns?: number;
    /** 이 턴에 넣은 승격된 지침 */
    guidanceIds?: readonly string[];
    /** 상한을 넘어 싣지 못한 지침 — 실은 것이 있을 때만 생긴다(지침 하나는 상한보다 짧다) */
    guidanceDroppedIds?: readonly string[];
    /** 답변의 메시지 id — 지침을 넣은 턴에만 남긴다. 그 답의 좋아요·싫어요를 지침에 잇는 열쇠다 */
    messageId?: string;
}

/** PURE: 턴의 끝 → 증거. 정상으로 끝난 턴은 지침을 넣었을 때만 남긴다 — 지침을 쓴 턴의 성공률을 재야 한다. 나머지의 분모는 chat_requests 에 있다. */
export function chatTurnEvents(turn: ChatTurnEnd): EvidenceEvent[] {
    const guided = (turn.guidanceIds?.length ?? 0) > 0;
    if (turn.status === 'ok' && !guided) return [];
    const kind = turn.status === 'ok' ? { signalType: 'task_outcome', outcome: 'success' } as const : turn.status === 'aborted'
        ? { signalType: 'turn_interrupted', outcome: 'cancelled' } as const
        : { signalType: turn.reasoningOnly ? 'reasoning_only' : 'task_outcome', outcome: 'failure' } as const;
    return [{
        ...kind, surface: 'chat', scope: chatScope(turn.agentId), userId: turn.userId, agentId: turn.agentId, modelId: turn.model,
        taskRef: turn.requestId, dedupeKey: `chat:${turn.requestId}:turn`,
        payload: {
            ...(turn.errorCode ? { error_code: turn.errorCode } : {}),
            ...(turn.toolTurns !== undefined ? { tool_turns: turn.toolTurns } : {}),
            ...(guided ? { guidance_ids: turn.guidanceIds, ...(turn.messageId ? { message_id: turn.messageId } : {}) } : {}),
            ...(guided && turn.guidanceDroppedIds?.length ? { guidance_dropped_ids: turn.guidanceDroppedIds } : {}),
        },
    }];
}

/** 요청 밖에서 부르면 언제 시작한 턴인지 몰라 남기지 않는다. 아래 도구도 같다 */
export function recordChatTurnEvidence(turn: ChatTurnEnd): void {
    const startedAt = getRequestStartedAt();
    if (!startedAt) return;
    recordEvidence(() => chatTurnEvents(turn).map((e) => ({ ...e, startedAt })));
}

/** 채팅 도구 호출의 실패·거절. 사용자가 멈춘 호출은 도구 오류가 아니므로 부르는 쪽이 거른다. */
export function recordChatToolEvidence(p: { userId?: string; /** 그 턴을 맡은 에이전트 — 턴의 실패와 같은 범위에 쌓이게 */ agentId?: string; toolName: string; message: string; denial?: ToolPolicyDenial }): void {
    const [requestId, startedAt] = [getRequestId(), getRequestStartedAt()];
    if (!startedAt) return;
    recordEvidence(() => {
        const kind = classifyToolError(p.message).category;
        const denied = p.denial !== undefined && p.denial.kind !== 'circuit';
        return [{
            surface: 'chat', signalType: 'tool_error', outcome: denied ? 'denied' : kind === 'timeout' ? 'timeout' : 'failure',
            scope: chatScope(p.agentId), userId: p.userId, agentId: p.agentId, taskRef: requestId, startedAt,
            payload: { tool: p.toolName, ...(p.denial ? { policy: p.denial.kind } : { error_kind: kind }) },
        }];
    });
}

type FeedbackSignal = 'thumbs_up' | 'thumbs_down' | 'regenerate';

/** 좋아요·싫어요·재생성. 담당 에이전트는 저장된 답변 행에서, 그 답에 실린 지침은 턴의 증거에서 찾는다 — 같은 버튼을 여러 번 눌러도 한 건이다. 제 대화의 답이 아니거나 그 턴이 언제 시작했는지 모르면 남기지 않는다. */
export function recordChatFeedbackEvidence(p: { clientMessageId: string; userId?: string; signal: FeedbackSignal }): void {
    const { userId } = p;
    if (!userId) return;
    recordEvidence(async () => {
        const [row, answeredWith] = await Promise.all([
            new ConversationRepository(getPool()).getOwnAnswer(p.clientMessageId, userId), new RsiEvidenceRepository(getPool()).guidanceOfAnswer(p.clientMessageId, userId),
        ]);
        if (!row?.turn_started_at) return [];
        return [{
            surface: 'chat', signalType: 'user_feedback', outcome: p.signal === 'thumbs_up' ? 'success' : 'failure',
            scope: chatScope(row.agent_id), userId, agentId: row.agent_id, taskRef: p.clientMessageId, startedAt: row.turn_started_at,
            dedupeKey: `chat:${p.clientMessageId}:feedback:${userId}:${p.signal}`,
            payload: { signal: p.signal, ...(answeredWith.length > 0 ? { answered_with: answeredWith } : {}) },
        }];
    });
}
