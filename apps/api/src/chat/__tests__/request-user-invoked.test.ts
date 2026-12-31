/**
 * processChat — 사용자가 이 턴에 `/이름` 으로 직접 부른 것의 id 를 턴 요청에 싣는다(ChatMessageRequest.userInvokedIds).
 * 모델이 스스로 열 수 없는 스킬을 그 턴에서만 여는 근거다. REST·OpenAI 호환은 여기서 `/이름` 을 확장하고, WS 는 먼저 확장해 id 를 넘긴다.
 * 실제 ChatRequestHandler 와 slash-command 를 쓰고 DB·모델·스킬 포트만 막는다(request-turn-attachments.test 와 같은 경계).
 */
const mockProcessMessage = jest.fn();
const mockFind = jest.fn();

jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));
jest.mock('../../runtime-ports/skill-runtime', () => ({
    ...jest.requireActual('../../runtime-ports/skill-runtime'),
    getSkillRuntime: () => ({ findSkillByCommand: mockFind, recordUsage: () => undefined }),
}));
jest.mock('../request-persistence', () => ({ ensureSession: async () => 's-1', saveUserMessage: async () => undefined, saveAssistantMessage: async () => 'msg-1' }));
jest.mock('../../services/ChatService', () => ({
    ChatService: jest.fn().mockImplementation(() => ({ processMessage: (...a: unknown[]) => mockProcessMessage(...a), getDelegatedTasks: () => [] })),
}));
jest.mock('../tool-calling-path', () => ({ handleToolCallingPath: jest.fn() }));
jest.mock('../../cluster/manager', () => ({}));
jest.mock('../../llm', () => ({ createClient: () => ({ model: 'engine-m' }) }));
jest.mock('../profile-resolver', () => ({ buildExecutionPlan: () => ({ resolvedEngine: 'engine-m' }) }));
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
jest.mock('../request-artifacts', () => ({ persistResponseArtifacts: async (r: string) => ({ cleanedResponse: r, extractedArtifacts: [] }) }));
jest.mock('../request-branch-meta', () => ({ validateBranchMeta: async () => undefined }));
jest.mock('../../services/chat-service/thinking-summarizer', () => ({
    createThinkingSummarySession: () => ({ startFinal: async () => undefined, onThinking: () => undefined, getThinking: () => '' }),
}));

import { ChatRequestHandler } from '../request-handler';
import type { ChatRequestParams } from '../request-handler-types';

async function ask(over: Record<string, unknown>): Promise<{ message: string; userInvokedIds?: readonly string[]; startUserServers?: () => Promise<void> }> {
    mockProcessMessage.mockReset().mockResolvedValue('응답');
    await ChatRequestHandler.processChat({
        model: 'm1', userContext: { authenticatedUserId: 'u1', userRole: 'user', userId: 'u1' },
        clusterManager: { getBestNode: () => undefined }, onToken: () => undefined, ...over,
    } as unknown as ChatRequestParams);
    return mockProcessMessage.mock.calls[0][0];
}

beforeEach(() => mockFind.mockReset().mockImplementation(async (slug: string) => (slug === 'deep' ? { id: 'sk-deep', name: 'deep', content: '본문' } : null)));

it('REST 로 `/이름` 을 부르면 그 스킬의 id 를 싣는다', async () => {
    const req = await ask({ message: '/deep 해 줘' });
    expect(req.message).toContain('본문');
    expect(req.userInvokedIds).toEqual(['sk-deep']);
});

it('WS 가 먼저 확장해 넘긴 id 를 그대로 싣는다 — 여기서 다시 찾지 않는다', async () => {
    expect((await ask({ message: '[슬래시 명령: 스킬 "deep" 적용]\n본문', originalMessage: '/deep', userInvokedIds: ['sk-deep'] })).userInvokedIds).toEqual(['sk-deep']);
    expect(mockFind).not.toHaveBeenCalled();
});

it('부르지 않은 턴과 맞는 스킬이 없는 턴에는 싣지 않는다', async () => {
    for (const message of ['deep 스킬로 해 줘', '/no-such 해 줘']) expect(await ask({ message })).not.toHaveProperty('userInvokedIds');
});

it('호출자가 준 서버 띄우기 콜백을 파이프라인에 넘긴다 — 주지 않으면(REST) 싣지 않는다', async () => {
    const startUserServers = async (): Promise<void> => undefined;
    expect((await ask({ message: '안녕', startUserServers })).startUserServers).toBe(startUserServers);
    expect(await ask({ message: '안녕' })).not.toHaveProperty('startUserServers');
});
