/**
 * processChat — WS 가 넘긴 사전 주입 검색 결과 주소(`injectedSearchResultUrls`)를 채팅 요청(ChatMessageRequest)에 그대로 싣는다.
 * 채팅 승인이 "이 답변의 검색 결과 주소 그대로 읽기" 의 근거로 쓴다(external-provider → external-tool-batch noteSearchResultUrls).
 * 실제 ChatRequestHandler.processChat 을 부르고 DB·모델 경계만 막는다(request-session-ready.test 와 같은 경계).
 */
const mockEnsureSession = jest.fn();
const mockSaveUser = jest.fn();
const mockSaveAssistant = jest.fn();
const mockProcessMessage = jest.fn();
const mockToolPath = jest.fn();

jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));
jest.mock('../request-persistence', () => ({
    ensureSession: (...a: unknown[]) => mockEnsureSession(...a),
    saveUserMessage: (...a: unknown[]) => mockSaveUser(...a),
    saveAssistantMessage: (...a: unknown[]) => mockSaveAssistant(...a),
}));
jest.mock('../../services/ChatService', () => ({
    ChatService: jest.fn().mockImplementation(() => ({
        processMessage: (...a: unknown[]) => mockProcessMessage(...a),
        getDelegatedTasks: () => [],
    })),
}));
jest.mock('../tool-calling-path', () => ({ handleToolCallingPath: (...a: unknown[]) => mockToolPath(...a) }));
jest.mock('../../cluster/manager', () => ({}));
jest.mock('../../llm', () => ({ createClient: () => ({ model: 'engine-m' }) }));
jest.mock('../profile-resolver', () => ({ buildExecutionPlan: () => ({ resolvedEngine: 'engine-m' }) }));
jest.mock('../slash-command', () => ({ applySlashCommand: async (m: string) => m, languageDetectionInput: (r: string) => r }));
jest.mock('../../services/chat-service/language-resolver', () => ({ resolveLanguagePolicy: () => undefined }));
jest.mock('../fast-path-detector', () => ({ detectFastPath: () => ({ matched: false }) }));
jest.mock('../task-gate-session', () => ({ buildTaskGateSessionInput: () => ({}), startTaskGateSession: () => ({ finish: () => undefined }) }));
jest.mock('../../services/chat-service/history-summary-cache', () => ({ historySummaryCache: { get: () => null } }));
jest.mock('../history-presummary', () => ({ scheduleHistoryPresummary: () => undefined }));
jest.mock('../../providers/local-llm-provider', () => ({ LocalLLMProvider: jest.fn() }));
jest.mock('../../providers/provider-router', () => ({ ProviderRouter: jest.fn() }));
jest.mock('../../data/repositories/external-keys-repo', () => ({ ExternalKeysRepository: jest.fn() }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../data/conversation-db', () => ({ getConversationDB: () => ({}) }));
jest.mock('../request-artifacts', () => ({
    persistResponseArtifacts: async (r: string) => ({ cleanedResponse: r, extractedArtifacts: [] }),
}));
jest.mock('../request-branch-meta', () => ({ validateBranchMeta: async () => undefined }));
jest.mock('../../services/chat-service/thinking-summarizer', () => ({
    createThinkingSummarySession: () => ({ startFinal: async () => undefined, onThinking: () => undefined, getThinking: () => '' }),
}));

import { ChatRequestHandler } from '../request-handler';
import type { ChatRequestParams } from '../request-handler-types';

function params(over: Record<string, unknown> = {}): ChatRequestParams {
    return {
        message: '오늘 한국 주요 뉴스 3가지',
        model: 'm1',
        userContext: { authenticatedUserId: 'u1', userRole: 'user', userId: 'u1' },
        clusterManager: { getBestNode: () => undefined },
        onToken: () => undefined,
        ...over,
    } as unknown as ChatRequestParams;
}

beforeEach(() => {
    jest.clearAllMocks();
    mockEnsureSession.mockImplementation(async (sid?: string) => sid ?? 's-new-0001');
    mockSaveUser.mockResolvedValue(undefined);
    mockSaveAssistant.mockResolvedValue('msg-1');
    mockProcessMessage.mockResolvedValue('응답');
});

describe('processChat — 사전 주입 검색 결과 주소', () => {
    it('받은 결과 주소를 채팅 요청에 싣는다', async () => {
        const urls = ['https://v.daum.net/v/b0hRx5HlxR', 'http://www.sisunnews.co.kr/news/articleView.html?idxno=247701'];
        await ChatRequestHandler.processChat(params({ injectedSearchResultUrls: urls }));
        expect(mockProcessMessage.mock.calls[0][0].injectedSearchResultUrls).toEqual(urls);
    });

    it('없거나 비었으면 싣지 않는다(REST·openai 호환 경로는 넘기지 않는다)', async () => {
        await ChatRequestHandler.processChat(params());
        await ChatRequestHandler.processChat(params({ injectedSearchResultUrls: [] }));
        expect(mockProcessMessage.mock.calls.map((c) => 'injectedSearchResultUrls' in c[0])).toEqual([false, false]);
    });
});

describe('processChat — 채팅 요청 id(clientRequestId) 전달 (하네스 C1)', () => {
    it('받은 요청 id 를 채팅 요청에 싣는다 — 위임 도구가 같은 요청의 재전송만 같은 작업으로 묶는다', async () => {
        await ChatRequestHandler.processChat(params({ clientRequestId: 'req-abcdef-0003' }));
        expect(mockProcessMessage.mock.calls[0][0].clientRequestId).toBe('req-abcdef-0003');
    });

    it('없으면 싣지 않는다', async () => {
        await ChatRequestHandler.processChat(params());
        expect('clientRequestId' in mockProcessMessage.mock.calls[0][0]).toBe(false);
    });
});
