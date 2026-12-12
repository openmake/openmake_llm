/**
 * WS 채팅 — 답의 웹 검색 횟수(시안 D12). 사전 검색(buildWebSearchContext 가 실제로 돌았을 때 1회)과 모델이 부른 검색 도구
 * (onMcpToolStart 의 web_search · fact_check · research_topic)를 같은 턴의 messageId 로 세어 search_count 로 보내고,
 * 마지막으로 보낸 값이 assistant 행 저장 길(takeMessageSearchCount)에 남는다 — 다시 연 답의 숫자가 생성 중과 같다.
 */
import type { WebSocket } from 'ws';

const processChat = jest.fn();
const buildWebSearchContext = jest.fn();
jest.mock('../../chat/request-handler', () => ({
    ChatRequestHandler: {
        resolveUserContextFromWebSocket: () => ({ userId: 'guest', userRole: 'guest', userTier: 'free' }),
        processChat: (p: unknown) => processChat(p),
    },
}));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({ buildWebSearchContext: (o: unknown) => buildWebSearchContext(o) }));
jest.mock('../../services/chat-service/turn-integrations', () => ({
    collectContextRefs: () => undefined,
    collectTurnContexts: async () => ({ sources: [] }),
}));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../chat/slash-command', () => ({
    applySlashCommand: async (m: string) => m, mergeActivatedSkillNames: (a: string[]) => a, languageDetectionInput: (r: string) => r,
}));

import { handleChatMessage } from '../ws-chat-handler';
import { clearMessageSearchCounts, takeMessageSearchCount } from '../../chat/message-search-count';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';
import type { ChatRequestParams } from '../../chat/request-handler-types';

const log = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

/** 한 턴을 보내고 processChat 안에서 도구 시작을 흉내 낸다 — 보낸 이벤트와 processChat 인자를 돌려준다 */
async function turn(preSearched: boolean, tools: string[]): Promise<{ events: Array<Record<string, unknown>>; params: ChatRequestParams }> {
    const events: Array<Record<string, unknown>> = [];
    const ws = { OPEN: 1, readyState: 1, send: (raw: string) => events.push(JSON.parse(raw)) } as unknown as WebSocket;
    buildWebSearchContext.mockResolvedValue({ webSearchContext: '', isCurrentEventsQuery: false, sources: [], searched: preSearched });
    processChat.mockReset();
    processChat.mockImplementation(async (p: ChatRequestParams) => {
        for (const toolName of tools) p.onMcpToolStart?.({ toolName });
        throw new Error('ABORTED'); // 이후 경로는 관심 밖
    });
    const extWs = { _abortController: null } as unknown as ExtendedWebSocket;
    await handleChatMessage(ws, { type: 'chat', model: 'm1', message: '오늘 소식' } as WSMessage, { cluster: {} as never, extWs, logger: log });
    expect(processChat).toHaveBeenCalledTimes(1);
    return { events, params: processChat.mock.calls[0][0] as ChatRequestParams };
}

const counts = (events: Array<Record<string, unknown>>) => events.filter((e) => e.type === 'search_count');

beforeEach(() => clearMessageSearchCounts());

it('사전 검색 1회 + 검색 도구 2회 → 1 · 2 · 3 을 보내고, 저장 길에는 마지막 값 3 이 남는다', async () => {
    const { events, params } = await turn(true, ['web_search', 'web_scrape', 'mcp::fact_check']);
    const sent = counts(events);
    expect(sent.map((e) => e.count)).toEqual([1, 2, 3]);
    expect(new Set(sent.map((e) => e.messageId))).toEqual(new Set([params.clientMessageId]));
    expect(takeMessageSearchCount(params.clientMessageId)).toBe(3);
});

it('검색 도구는 그 도구의 mcp_tool_start 보다 먼저 센다 — 화면의 도구 카드 수보다 작아지지 않는다', async () => {
    const { events } = await turn(false, ['web_search']);
    const types = events.map((e) => e.type).filter((t) => t === 'search_count' || t === 'mcp_tool_start');
    expect(types).toEqual(['search_count', 'mcp_tool_start']);
});

it('사전 검색이 돌지 않았고 검색 도구도 없으면 search_count 를 보내지 않고 저장 값도 없다(필드 없이 저장)', async () => {
    const { events, params } = await turn(false, ['web_scrape']);
    expect(counts(events)).toEqual([]);
    expect(takeMessageSearchCount(params.clientMessageId)).toBeUndefined();
});
