/**
 * REST 채팅(`/api/chat`·`/api/chat/stream`)의 턴 통합 — 웹소켓 처리기와 같은 훅(collectTurnContexts)으로 세션에 연결된 문서의 근거와
 * 지침을 받고, 이 턴의 출처를 모은다.
 *
 * `processChat` 안에서 부르지 않는다. 웹소켓은 넘기기 전에 스스로 부르므로 두 번 검색하게 되고, 같은 함수를 쓰는 OpenAI 호환 길은
 * 연결된 대화를 지원하지 않는다.
 * 권한 근거는 통합이 읽는 DB 의 연결뿐이다 — 요청 본문에서는 세션 id 와 메시지만 넘긴다.
 *
 * @module chat/rest-turn-context
 */
import { collectTurnContexts } from '../services/chat-service/turn-integrations';
import { createTurnSourceEmitter } from '../sockets/ws-chat-sources';
import type { SearchSourceRef } from '../tools/web-search/types';
import { createLogger } from '../utils/logger';
import { detectLanguage } from './language-policy';
import type { ChatRequestParams, ChatUserContext } from './request-handler-types';

const logger = createLogger('RestTurnContext');

export interface RestTurnInput {
    userContext: ChatUserContext;
    /** 라우트가 소유권을 확인한 세션 — 새 대화의 첫 턴이면 없다 */
    sessionId: string | undefined;
    message: string;
    /** 요청이 실은 외부 도구 — 있으면 processChat 이 근거를 쓰지 않는 길(handleToolCallingPath)로 가므로 찾지 않는다 */
    tools?: readonly unknown[];
    /** 이 턴의 메시지 id — 답변을 저장할 때 같은 id 로 출처를 찾는다 */
    messageId: string;
    /** 지금까지의 출처 전체 — 도구가 출처를 더할 때마다 다시 부른다 */
    onSources: (sources: SearchSourceRef[]) => void;
}

type TurnContexts = Awaited<ReturnType<typeof collectTurnContexts>>;

/** 통합마다의 실패는 collectTurnContexts 가 넘기고, 그 밖의 실패(통합 불러오기 등)는 여기서 넘긴다 — 근거를 못 찾았다고 답까지 막지 않는다 */
async function contextsOf(input: RestTurnInput): Promise<TurnContexts> {
    try {
        return await collectTurnContexts({
            userId: input.userContext.authenticatedUserId ?? undefined,
            sessionId: input.sessionId,
            message: input.message,
            userLang: detectLanguage(input.message).language,
        });
    } catch (err) {
        logger.warn(`턴 컨텍스트를 준비하지 못했다 — 근거 없이 답한다: ${err instanceof Error ? err.message : String(err)}`);
        return { contextBlock: '', systemPromptPart: '', sources: [] };
    }
}

/** 통합의 컨텍스트를 모아 processChat 에 그대로 펼쳐 넣을 값으로 돌려준다 */
export async function prepareRestTurn(input: RestTurnInput): Promise<Pick<ChatRequestParams, 'fileContext' | 'turnSystemPromptPart' | 'sourceNumberBase' | 'onMcpToolResult'>> {
    if (input.tools?.length) return {};
    const { contextBlock, systemPromptPart, sources } = await contextsOf(input);
    const addToolSources = createTurnSourceEmitter((event) => input.onSources(event.sources as SearchSourceRef[]), input.messageId, sources);
    return {
        fileContext: contextBlock || undefined,
        turnSystemPromptPart: systemPromptPart || undefined,
        sourceNumberBase: sources.length || undefined, // 도구 출처는 이 뒤 번호로 이어 붙는다
        onMcpToolResult: (event) => addToolSources(event.sources),
    };
}
