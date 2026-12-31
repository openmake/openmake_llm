/**
 * 채팅 시작 훅 — WS 핸들러는 열린 채팅으로 적기만 하고, 서버 띄우기는 콜백으로 파이프라인에 넘긴다(내부 전용인지 정해진 뒤 부른다).
 */
import type { WebSocket } from 'ws';

const processChat = jest.fn();
jest.mock('../../chat/request-handler', () => ({
    ChatRequestHandler: {
        resolveUserContextFromWebSocket: () => ({ userId: 'u1', userRole: 'user', userTier: 'free' }),
        processChat: (p: unknown) => processChat(p),
    },
}));
jest.mock('../../chat/model-selector', () => ({ selectOptimalModel: async () => ({ model: 'local-default', reason: '' }) }));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({ buildWebSearchContext: async () => ({ webSearchContext: '', sources: [] }) }));
jest.mock('../../services/chat-service/turn-integrations', () => ({ collectContextRefs: () => undefined, collectTurnContexts: async () => ({ sources: [] }) }));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../chat/slash-command', () => ({
    applySlashCommand: async (m: string) => m, mergeActivatedSkillNames: (a: string[]) => a, languageDetectionInput: (r: string) => r,
}));

import { handleChatMessage } from '../ws-chat-handler';
import { getToolRuntime, registerToolRuntime, resetToolRuntime } from '../../runtime-ports/tool-runtime';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';
import type { ChatRequestParams } from '../../chat/request-handler-types';

const onChatStart = jest.fn(async () => undefined);
const onChatEnd = jest.fn(async () => undefined);
beforeEach(() => {
    jest.clearAllMocks();
    registerToolRuntime({ ...getToolRuntime(), onChatStart, onChatEnd });
});
afterEach(() => resetToolRuntime());

/** 턴 하나 — 파이프라인 자리에서 during 을 부르고 끝낸다 */
async function turn(userId: string | undefined, during: (p: ChatRequestParams) => Promise<void>): Promise<void> {
    // 핸들러가 삼키지 않게 단언 오류는 따로 담아 밖에서 던진다
    let failure: unknown;
    processChat.mockImplementation(async (p: ChatRequestParams) => { await during(p).catch((e: unknown) => { failure = e; }); throw new Error('ABORTED'); });
    const ws = { OPEN: 1, readyState: 1, send: () => undefined } as unknown as WebSocket;
    const extWs = { _abortController: null, _authenticatedUserId: userId, _authenticatedUserRole: 'user' } as unknown as ExtendedWebSocket;
    const log = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
    await handleChatMessage(ws, { type: 'chat', message: '안녕', sessionId: 'chat-1' } as unknown as WSMessage, { cluster: {} as never, extWs, logger: log });
    await new Promise((r) => setImmediate(r));
    if (failure) throw failure;
    expect(processChat).toHaveBeenCalledTimes(1);
}

it('장부만 적고, 띄우기는 파이프라인이 부를 때 같은 채팅으로 한다', async () => {
    await turn('u1', async (p) => {
        await new Promise((r) => setImmediate(r));
        expect(onChatStart.mock.calls).toEqual([['u1', 'chat-1', { startServers: false }]]);
        await p.startUserServers!();
        expect(onChatStart.mock.calls.slice(1)).toEqual([['u1', 'chat-1', { startServers: true }]]);
    });
    expect(onChatEnd.mock.calls).toEqual([['u1', 'chat-1']]);
});

it('로그인하지 않은 채팅은 띄울 것이 없다', async () => {
    await turn(undefined, async (p) => { expect(p.startUserServers).toBeUndefined(); });
    expect(onChatStart).not.toHaveBeenCalled();
});
