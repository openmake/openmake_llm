/**
 * 말이 드러나지 않는 메시지("2")는 대화의 말을 따른다 — 실제 WS 핸들러 → 실제 ChatRequestHandler.processChat 경로에서
 * 검색 문맥·턴 문맥의 말과 생각 요약의 말이 답변(message-pipeline-language.test.ts)과 같아야 한다.
 * DB·모델 경계만 막는다.
 */
import type { WebSocket } from 'ws';

const searched = jest.fn();
const turnContexts = jest.fn();
const summarized = jest.fn();

jest.mock('../../chat/request-persistence', () => ({
    ensureSession: async (sid?: string) => sid ?? 's-new-0001', saveUserMessage: async () => undefined, saveAssistantMessage: async () => 'msg-1',
}));
jest.mock('../../services/ChatService', () => ({ ChatService: jest.fn().mockImplementation(() => ({ processMessage: async () => '답', getDelegatedTasks: () => [] })) }));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({
    buildWebSearchContext: async (p: { userLang: string }) => { searched(p.userLang); return { webSearchContext: '', sources: [] }; },
}));
jest.mock('../../services/chat-service/turn-integrations', () => ({
    collectContextRefs: () => undefined, getActiveChatTurnIntegrations: () => [],
    collectTurnContexts: async (p: { userLang: string }) => { turnContexts(p.userLang); return { sources: [] }; },
}));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../chat/model-selector', () => ({ selectOptimalModel: async () => ({ model: 'm1', reason: '' }) }));
jest.mock('../../services/chat-service/answer-verifier', () => ({ dispatchAnswerVerification: () => undefined }));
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

const KO = [{ role: 'user', content: 'https://github.com/cloudflare/mcp-server-cloudflare 설치해줘' }, { role: 'assistant', content: '1. docs\n2. blog' }];

async function send(msg: Partial<WSMessage>) {
    const ws = { OPEN: 1, readyState: 1, send: () => undefined } as unknown as WebSocket;
    const extWs = { OPEN: 1, readyState: 1, send: () => undefined, _abortController: null, _authenticatedUserId: 'u1', _authenticatedUserRole: 'user' } as unknown as ExtendedWebSocket;
    const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
    await handleChatMessage(ws, { type: 'chat', model: 'm1', ...msg } as WSMessage, { cluster: { getBestNode: () => undefined } as never, extWs, logger });
    return { search: searched.mock.lastCall?.[0], turn: turnContexts.mock.lastCall?.[0], summary: summarized.mock.lastCall?.[0] };
}

beforeEach(() => jest.clearAllMocks());

it('번호로 고른 턴은 대화의 말을 쓴다', async () => {
    expect(await send({ message: '2', history: KO })).toEqual({ search: 'ko', turn: 'ko', summary: 'ko' });
});

it('말이 드러난 메시지는 그 말을 쓴다', async () => {
    expect(await send({ message: 'What does the blog server do?', history: KO })).toEqual({ search: 'en', turn: 'en', summary: 'en' });
});

it('사용자가 고른 언어가 먼저다', async () => {
    expect(await send({ message: '2', history: KO, language: 'ja' })).toEqual({ search: 'ja', turn: 'ja', summary: 'ja' });
});
