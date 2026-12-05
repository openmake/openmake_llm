/**
 * WS chat 의 설정 언어(`language`)는 입구에서 지원 언어 코드로 거른다 — 그 밖의 값은 `language` 를 안 보낸 요청과 같다.
 * 거르지 않으면 원래 값이 검색 문맥까지 가서, 프로토타입 키(`toString` 등)면 최신 정보 경고가 `## ⚠️ undefined` 로
 * 모델에 들어가고 검색 주소가 `undefined.wikipedia.org`·`…&undefined` 가 됐다.
 * 실제 WS 핸들러 → 실제 검색 문맥(buildWebSearchContext) → 실제 ChatRequestHandler 경로를 돌리고, 검색 호출·DB·모델 경계만 막는다.
 */
import type { WebSocket } from 'ws';

const processed = jest.fn();
const searched = jest.fn();
const turnContexts = jest.fn();
const summarized = jest.fn();

jest.mock('../../tools/web-search/search-orchestrator', () => ({
    performWebSearch: async (_q: string, o: { language?: unknown }) => { searched(o.language); return []; },
}));
jest.mock('../../chat/request-persistence', () => ({
    ensureSession: async (sid?: string) => sid ?? 's-new-0001', saveUserMessage: async () => undefined, saveAssistantMessage: async () => 'msg-1',
}));
jest.mock('../../services/ChatService', () => ({ ChatService: jest.fn().mockImplementation(() => ({ processMessage: async (req: unknown) => { processed(req); return '답'; }, getDelegatedTasks: () => [] })) }));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../services/chat-service/turn-integrations', () => ({
    collectContextRefs: () => undefined, getActiveChatTurnIntegrations: () => [],
    collectTurnContexts: async (p: { userLang: string }) => { turnContexts(p.userLang); return { sources: [] }; },
}));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../chat/model-selector', () => ({ selectOptimalModel: async () => ({ model: 'm1', reason: '' }) }));
jest.mock('../../data/conversation-debug-queue', () => ({ enqueueDebugCapture: async () => null, DEBUG_QUEUE_TTL_MS: { 'auto-error': 1 } }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ onChatStart: async () => undefined, onChatEnd: async () => undefined }) }));
jest.mock('../../llm', () => ({ createClient: () => ({ model: 'engine-m' }) }));
jest.mock('../../chat/profile-resolver', () => ({ buildExecutionPlan: () => ({ resolvedEngine: 'engine-m' }) }));
jest.mock('../../chat/fast-path-detector', () => ({ detectFastPath: () => ({ matched: false }) }));
jest.mock('../../chat/task-gate-session', () => ({ buildTaskGateSessionInput: () => ({}), startTaskGateSession: () => ({ finish: () => undefined }) }));
jest.mock('../../services/chat-service/history-summary-cache', () => ({ historySummaryCache: { get: () => null } }));
jest.mock('../../chat/history-presummary', () => ({ scheduleHistoryPresummary: () => undefined }));
jest.mock('../../providers/local-llm-provider', () => ({ LocalLLMProvider: jest.fn() }));
jest.mock('../../providers/provider-router', () => ({ ProviderRouter: jest.fn() }));
jest.mock('../../data/repositories/external-keys-repo', () => ({ ExternalKeysRepository: jest.fn() }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../data/conversation-db', () => ({ getConversationDB: () => ({}) }));
jest.mock('../../chat/request-artifacts', () => ({ persistResponseArtifacts: async (r: string) => ({ cleanedResponse: r, extractedArtifacts: [] }) }));
jest.mock('../../chat/request-branch-meta', () => ({ validateBranchMeta: async () => undefined }));
jest.mock('../../services/chat-service/thinking-summarizer', () => ({
    createThinkingSummarySession: (...a: unknown[]) => { summarized(a[3]); return { startFinal: async () => undefined, onThinking: () => undefined, getThinking: () => '' }; },
}));

import { handleChatMessage } from '../ws-chat-handler';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';

/** 시사 질의(최신 정보 경고가 붙는다) + 웹검색 토글 — 검색 결과 0건이라 경고가 검색 문맥으로 들어간다 */
const NEWS_KO = '오늘 최신 뉴스 알려줘';

async function send(language: unknown, message = NEWS_KO) {
    jest.clearAllMocks();
    const ws = { OPEN: 1, readyState: 1, send: () => undefined } as unknown as WebSocket;
    const extWs = { OPEN: 1, readyState: 1, send: () => undefined, _abortController: null, _authenticatedUserId: 'u1', _authenticatedUserRole: 'user' } as unknown as ExtendedWebSocket;
    const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
    const msg = { type: 'chat', model: 'm1', message, webSearch: true, ...(language !== undefined ? { language } : {}) } as unknown as WSMessage;
    await handleChatMessage(ws, msg, { cluster: { getBestNode: () => undefined } as never, extWs, logger });
    const req = processed.mock.lastCall?.[0] as { webSearchContext?: string; userLanguagePreference?: string };
    return {
        search: searched.mock.lastCall?.[0],
        context: req.webSearchContext,
        turn: turnContexts.mock.lastCall?.[0],
        summary: summarized.mock.lastCall?.[0],
        preference: req.userLanguagePreference,
    };
}

describe('WS chat 설정 언어 입구 정규화', () => {
    it.each([
        'toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf',
        'xx', 'en-US', 'zh-CN', 'zh-Hans', 'KO', 'ko-KR', '', '   ',
        123, { a: 1 }, ['ko'],
    ])('지원하지 않는 값(%p)은 language 를 안 보낸 요청과 같다', async (language) => {
        const none = await send(undefined);
        const got = await send(language);
        expect(got).toEqual(none);
        expect(got).toMatchObject({ search: 'ko', turn: 'ko', summary: 'ko', preference: undefined });
        expect(got.context).toContain('주의: 실시간 정보 미반영');
        expect(got.context).not.toContain('undefined');
    });

    it('지원 언어 코드는 종전대로 설정 언어 — 앞뒤 공백도 종전대로 무시', async () => {
        // 시사 판정은 설정 언어의 키워드로 한다 — 일본어 키워드(ニュース)가 든 한국어 메시지
        for (const language of ['ja', ' ja ']) {
            const got = await send(language, `${NEWS_KO} ニュース`);
            expect(got).toMatchObject({ search: 'ja', turn: 'ja', summary: 'ja', preference: 'ja' });
            expect(got.context).toContain('注意: リアルタイム情報未反映');
            expect(got.context).not.toContain('undefined');
        }
    });
});
