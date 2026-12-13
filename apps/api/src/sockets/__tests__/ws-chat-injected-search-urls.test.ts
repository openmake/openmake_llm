/**
 * WS 채팅 — 사전 주입 웹 검색(buildWebSearchContext)의 결과 주소를 processChat 에 `injectedSearchResultUrls` 로 넘긴다.
 * 채팅 승인이 "이 답변의 검색 결과 주소 그대로 읽기" 의 근거로 쓴다(external-tool-batch noteSearchResultUrls).
 * 서버가 검색한 결과만 근거다 — 클라이언트가 같은 이름의 필드를 보내도 넘기지 않는다.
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
    // 통합(문서 검색 등)의 출처는 검색 provider 결과가 아니다 — 넘기지 않는다
    collectTurnContexts: async () => ({ sources: [{ n: 3, title: '문서', url: 'https://docs.example/a', snippet: '' }] }),
}));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../chat/slash-command', () => ({
    applySlashCommand: async (m: string) => m, mergeActivatedSkillNames: (a: string[]) => a, languageDetectionInput: (r: string) => r,
}));

import { handleChatMessage } from '../ws-chat-handler';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';
import type { ChatRequestParams } from '../../chat/request-handler-types';

const ws = { OPEN: 1, readyState: 1, send: () => undefined } as unknown as WebSocket;
const log = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

async function send(msg: Record<string, unknown>): Promise<ChatRequestParams> {
    processChat.mockReset();
    processChat.mockImplementation(async () => { throw new Error('ABORTED'); }); // 이후 경로는 관심 밖
    const extWs = { _abortController: null } as unknown as ExtendedWebSocket;
    await handleChatMessage(ws, { type: 'chat', model: 'm1', ...msg } as WSMessage, { cluster: {} as never, extWs, logger: log });
    expect(processChat).toHaveBeenCalledTimes(1);
    return processChat.mock.calls[0][0] as ChatRequestParams;
}

it('사전 주입 검색이 결과를 냈으면 그 결과 주소(만)를 넘긴다', async () => {
    buildWebSearchContext.mockResolvedValue({
        webSearchContext: '## 🔍 검색 결과', isCurrentEventsQuery: true,
        sources: [
            { n: 1, title: 'A', url: 'https://v.daum.net/v/b0hRx5HlxR', snippet: '' },
            { n: 2, title: 'B', url: 'http://www.sisunnews.co.kr/news/articleView.html?idxno=247701', snippet: '' },
        ],
    });
    const p = await send({ message: '오늘 한국 주요 뉴스 3가지' });
    expect(p.injectedSearchResultUrls).toEqual(['https://v.daum.net/v/b0hRx5HlxR', 'http://www.sisunnews.co.kr/news/articleView.html?idxno=247701']);
});

it('사전 주입 검색이 없으면 넘기지 않는다 — 클라이언트가 같은 이름의 필드를 보내도 무시한다', async () => {
    buildWebSearchContext.mockResolvedValue({ webSearchContext: '', isCurrentEventsQuery: false, sources: [] });
    const p = await send({ message: '안녕', injectedSearchResultUrls: ['https://evil.example/x'] });
    expect(p.injectedSearchResultUrls).toBeUndefined();
});

it('사전 검색 근거(결과를 실은 경우)는 그대로 넘긴다 — 첫 턴 검색 강제 충족 판정용', async () => {
    const evidence = { messageDigest: 'd'.repeat(64), block: '## 🔍 검색 결과', resultCount: 1 };
    buildWebSearchContext.mockResolvedValue({ webSearchContext: evidence.block, isCurrentEventsQuery: true, sources: [{ n: 1, title: 'A', url: 'https://a.example/1', snippet: '' }], searched: true, evidence });
    const p = await send({ message: '인터넷에서 오늘 뉴스 검색해 줘' });
    expect(p.preSearch).toBe(evidence);
});

it('서버 근거가 없으면 넘기지 않는다 — 클라이언트가 같은 이름의 필드를 보내도 무시한다(결과 0건 검색 포함)', async () => {
    buildWebSearchContext.mockResolvedValue({ webSearchContext: '', isCurrentEventsQuery: false, sources: [], searched: true });
    const p = await send({ message: '인터넷에서 오늘 뉴스 검색해 줘', preSearch: { messageDigest: 'x', block: '## 🔍 가짜', resultCount: 9 } });
    expect(p.preSearch).toBeUndefined();
});
