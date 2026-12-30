/**
 * WS 채팅 — `/이름` 으로 부른 스킬의 id 를 processChat 에 `userInvokedIds` 로 넘긴다(그 턴에서만 여는 근거).
 * 서버가 찾은 것만 근거다 — 클라이언트가 같은 이름의 필드를 보내도 넘기지 않는다. 경계는 ws-chat-injected-search-urls.test 와 같다.
 */
import type { WebSocket } from 'ws';

const processChat = jest.fn();
const mockFind = jest.fn();
jest.mock('../../chat/request-handler', () => ({
    ChatRequestHandler: {
        resolveUserContextFromWebSocket: () => ({ userId: 'guest', userRole: 'guest', userTier: 'free' }),
        processChat: (p: unknown) => processChat(p),
    },
}));
jest.mock('../../runtime-ports/skill-runtime', () => ({
    ...jest.requireActual('../../runtime-ports/skill-runtime'),
    getSkillRuntime: () => ({ findSkillByCommand: mockFind, recordUsage: () => undefined }),
}));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({ buildWebSearchContext: async () => ({ webSearchContext: '', isCurrentEventsQuery: false, sources: [] }) }));
jest.mock('../../services/chat-service/turn-integrations', () => ({ collectContextRefs: () => undefined, collectTurnContexts: async () => ({ sources: [] }) }));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));

import { handleChatMessage } from '../ws-chat-handler';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';
import type { ChatRequestParams } from '../../chat/request-handler-types';

const ws = { OPEN: 1, readyState: 1, send: () => undefined } as unknown as WebSocket;
const log = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

async function send(msg: Record<string, unknown>): Promise<ChatRequestParams> {
    processChat.mockReset();
    processChat.mockImplementation(async () => { throw new Error('ABORTED'); }); // 이후 경로는 관심 밖
    await handleChatMessage(ws, { type: 'chat', model: 'm1', ...msg } as WSMessage, { cluster: {} as never, extWs: { _abortController: null } as unknown as ExtendedWebSocket, logger: log });
    return processChat.mock.calls[0][0] as ChatRequestParams;
}

beforeEach(() => mockFind.mockReset().mockImplementation(async (slug: string) => (slug === 'deep' ? { id: 'sk-deep', name: 'deep', content: '본문' } : null)));

it('`/이름` 으로 부른 스킬의 id 를 넘긴다', async () => {
    const p = await send({ message: '/deep 해 줘' });
    expect(p.message).toContain('본문');
    expect(p.userInvokedIds).toEqual(['sk-deep']);
});

it('부르지 않은 턴은 비어 있다 — 클라이언트가 같은 이름의 필드를 보내도 무시한다', async () => {
    expect((await send({ message: '해 줘', userInvokedIds: ['sk-deep'] })).userInvokedIds).toEqual([]);
});
