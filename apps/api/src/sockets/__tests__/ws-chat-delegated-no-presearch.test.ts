/** 문서 파일 제작으로 위임이 확정된 턴 — 사전 웹 검색과 주소 읽기를 하지 않는다. 확정되지 않은 턴은 종전대로 하고, 첨부 여부를 넘긴다. */
const processChat = jest.fn();
const buildWebSearchContext = jest.fn(async (_o: unknown) => ({ webSearchContext: '검색', sources: [], searched: true, isCurrentEventsQuery: true }));
const buildUrlContext = jest.fn(async (_m: string) => '');
jest.mock('../../chat/request-handler', () => ({
    ChatRequestHandler: {
        resolveUserContextFromWebSocket: () => ({ userId: 'u1', userRole: 'user', authenticatedUserId: 'u1' }),
        processChat: (p: unknown) => processChat(p),
    },
}));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({
    NO_PRE_SEARCH: jest.requireActual('../../tools/web-search/build-search-context').NO_PRE_SEARCH,
    buildWebSearchContext: (o: unknown) => buildWebSearchContext(o),
}));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../services/chat-service/attach-context', () => ({
    ...jest.requireActual('../../services/chat-service/attach-context'),
    buildUrlContext: (m: string) => buildUrlContext(m),
}));

import { handleChatMessage } from '../ws-chat-handler';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';

const IMAGE = 'data:image/png;base64,aGVsbG8=';

async function send(msg: Record<string, unknown>): Promise<{ webSearchContext?: string }> {
    processChat.mockReset().mockRejectedValue(new Error('ABORTED'));
    buildWebSearchContext.mockClear();
    buildUrlContext.mockClear();
    const ws = { OPEN: 1, readyState: 1, send: () => undefined } as never;
    const extWs = { _abortController: null, _authenticatedUserId: 'u1', _authenticatedUserRole: 'user' } as unknown as ExtendedWebSocket;
    const log = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
    await handleChatMessage(ws, { type: 'chat', model: 'gemini:g-1', ...msg } as unknown as WSMessage, { cluster: {} as never, extWs, logger: log });
    expect(processChat).toHaveBeenCalledTimes(1);
    return processChat.mock.calls[0][0] as { webSearchContext?: string };
}

it('이미지만 첨부한 pptx 제작 요청은 검색하지 않는다 — 웹 검색을 켰어도 작업이 직접 찾는다', async () => {
    const message = 'https://example.com 을 참고해서 이 이미지로 pptx 파일을 만들어줘. 현재 비율은 유지해줘';
    for (const webSearch of [false, true]) {
        expect((await send({ message, images: [IMAGE], webSearch })).webSearchContext).toBe('');
        expect(buildWebSearchContext).not.toHaveBeenCalled();
        expect(buildUrlContext).not.toHaveBeenCalled();
    }
});

it('확정되지 않은 턴은 종전대로 검색하고 첨부 여부를 넘긴다', async () => {
    expect((await send({ message: '이 사진 현재 어디야?', images: [IMAGE] })).webSearchContext).toBe('검색');
    expect(buildWebSearchContext).toHaveBeenCalledWith(expect.objectContaining({ hasAttachments: true }));
    await send({ message: '현재 환율은?' });
    expect(buildWebSearchContext).toHaveBeenCalledWith(expect.objectContaining({ hasAttachments: false }));
});

it('작업 대신 채팅으로 다시 보낸 턴(위임 도구 끔)은 종전대로 검색 판정을 한다', async () => {
    await send({ message: '이 이미지로 pptx 파일을 만들어줘', images: [IMAGE], enabledTools: { delegate_agent_task: false } });
    expect(buildWebSearchContext).toHaveBeenCalledTimes(1);
});
