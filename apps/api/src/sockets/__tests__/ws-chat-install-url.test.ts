/**
 * 메시지 속 주소의 페이지를 미리 읽는가 — 설치만 부탁한 턴은 설치 엔진이 그 주소를 읽으므로 긁지 않고, 다른 말이 섞였으면 종전대로 읽어
 * 나머지 말에 답한다. 실제 WS 핸들러를 돌리고 DB·모델·페이지 읽기만 막는다.
 */
import type { WebSocket } from 'ws';

const read = jest.fn();

jest.mock('../../services/chat-service/attach-context', () => ({
    ...jest.requireActual('../../services/chat-service/attach-context'),
    buildUrlContext: async (message: string) => { read(message); return ''; },
}));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({ buildWebSearchContext: async () => ({ webSearchContext: '', sources: [] }) }));
jest.mock('../../services/chat-service/turn-integrations', () => ({
    collectContextRefs: () => undefined, getActiveChatTurnIntegrations: () => [], collectTurnContexts: async () => ({ sources: [] }),
}));
jest.mock('../../chat/request-idempotency', () => ({ ...jest.requireActual('../../chat/request-idempotency'), claimClientRequestShared: async () => ({}) }));
jest.mock('../../data/conversation-debug-queue', () => ({ enqueueDebugCapture: async () => null, DEBUG_QUEUE_TTL_MS: { 'auto-error': 1 } }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ onChatStart: async () => undefined, onChatEnd: async () => undefined }) }));

import { ChatRequestHandler } from '../../chat/request-handler';
import { handleChatMessage } from '../ws-chat-handler';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';

// 답을 만들기 전까지만 본다
beforeEach(() => { jest.spyOn(ChatRequestHandler, 'processChat').mockRejectedValue(new Error('여기까지')); });

async function pagesRead(message: string): Promise<string[]> {
    read.mockClear();
    const ws = { OPEN: 1, readyState: 1, send: () => undefined } as unknown as WebSocket;
    const extWs = { OPEN: 1, readyState: 1, send: () => undefined, _abortController: null, _authenticatedUserId: 'u1', _authenticatedUserRole: 'user' } as unknown as ExtendedWebSocket;
    const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
    await handleChatMessage(ws, { type: 'chat', model: 'm1', message } as WSMessage, { cluster: { getBestNode: () => undefined } as never, extWs, logger });
    return read.mock.calls.map(([text]) => text as string);
}

const REPO = 'https://github.com/cloudflare/mcp-server-cloudflare';

it.each([`${REPO} 설치해줘`, `install ${REPO}`, 'https://mcp.deepwiki.com/mcp 연결해줘'])('설치만 부탁했으면 읽지 않는다: %s', async (message) => {
    expect(await pagesRead(message)).toEqual([]);
});

it.each([
    `${REPO} 설치하고 라이선스도 알려줘`,
    `회사에서 쓸 건데 ${REPO} 설치해줘`,
    `${REPO} 에서 docs랑 blog 설치해줘`,
    `${REPO} 요약해줘`,
])('다른 말이 섞였거나 설치가 아니면 종전대로 읽는다: %s', async (message) => {
    expect(await pagesRead(message)).toEqual([message]);
});
