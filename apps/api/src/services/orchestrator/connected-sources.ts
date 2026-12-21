/**
 * 계획 단계에 알릴 연결된 자료원 — 이 턴에 채팅 모델이 답하면서 직접 조회할 수 있는 것(통합이 낸 글, 2026-12-21).
 * Planner 가 같은 자료를 찾는 웹 검색을 따로 세우지 않게 한다. 자료원을 모르면 그 자료원이 다루는 조문·문서를 찾는 요청에도 검색을 붙이고,
 * 본 모델은 그 결과로 답해 버린다.
 *
 * @module services/orchestrator/connected-sources
 */
import { collectPlannerContextParts } from '../chat-service/turn-integrations';
import type { ChatMessageRequest } from '../chat-service-types';
import { createLogger } from '../../utils/logger';

const logger = createLogger('OrchestratorConnectedSources');

export interface ConnectedSourcesInput {
    req: ChatMessageRequest;
    userId?: string;
    /** 산출물을 이 답변에 바로 쓰는 턴 — 도구 선별이 쓰는 값과 같다 */
    artifactTurn?: boolean;
    /** 답할 채팅 모델이 도구를 부를 수 있는가 — 못 부르면 연결된 자료원도 조회하지 못한다. 알릴 자료원이 있을 때만 묻는다 */
    chatModelCallsTools?: () => Promise<boolean>;
}

/** 던지지 않는다 — 실패하거나 채팅 모델이 도구를 못 부르면 빈 배열이고, 그러면 자료원이 없는 사용자와 똑같이 계획한다 */
export async function connectedSourcesOf({ req, userId, artifactTurn, chatModelCallsTools }: ConnectedSourcesInput): Promise<string[]> {
    if (!userId) return [];
    try {
        const parts = await collectPlannerContextParts({ userId, message: req.message ?? '', artifact: artifactTurn === true, turn: req });
        return parts.length > 0 && await chatModelCallsTools?.() ? parts : [];
    } catch (err) {
        logger.warn(`연결된 자료원 문맥 실패 — 없이 계획: ${err instanceof Error ? err.message : String(err)}`);
        return [];
    }
}
