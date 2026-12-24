/**
 * processChat — 위임 작업 첨부(ChatMessageRequest.attachments).
 * WS·OpenAI 호환은 이번 턴 첨부를 만들어 넘기지만 REST(/api/chat·/stream)는 넘기지 않아, REST 로 붙인 이번 턴 이미지가 위임 작업에
 * 가지 않았다. 이전 메시지 이미지 대체(services/chat-service/delegate-attachments)가 생긴 뒤로는 방금 저장한 이번 턴 이미지를
 * "이전 메시지" 로 집게 된다 — 호출자가 첨부를 넘기지 않으면 이번 턴 이미지로 만든다.
 * 실제 ChatRequestHandler.processChat 을 부르고 DB·모델 경계만 막는다(request-injected-search-urls.test 와 같은 경계).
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
/** 작업 게이트 — 위임이 정해진 턴(delegated)인지에 따라 끝낼 때 다른 값을 낸다 */
const mockStartTaskGate = jest.fn((input: { delegated?: boolean }) => ({ finish: () => (input.delegated ? undefined : { pTrue: 0.9 }) }));
jest.mock('../task-gate-session', () => ({
    buildTaskGateSessionInput: (req: { delegated?: boolean }) => ({ delegated: req.delegated }),
    startTaskGateSession: (input: { delegated?: boolean }) => mockStartTaskGate(input),
}));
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

/** 1×1 PNG */
const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function params(over: Record<string, unknown> = {}): ChatRequestParams {
    return {
        message: '이 악보를 PPT 로',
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

describe('processChat — 위임 작업 첨부', () => {
    it('호출자가 첨부를 넘기지 않아도(REST) 이번 턴 이미지를 위임 첨부로 싣는다', async () => {
        await ChatRequestHandler.processChat(params({ images: [PNG_DATA_URL] }));
        expect(mockProcessMessage.mock.calls[0][0].attachments).toEqual({ images: [PNG_DATA_URL] });
    });

    it('호출자가 넘긴 첨부(WS·OpenAI 호환)는 그대로 둔다', async () => {
        const attachments = { files: [{ name: 'a.csv', type: 'text/csv', content: 'x' }] };
        await ChatRequestHandler.processChat(params({ images: [PNG_DATA_URL], attachments }));
        expect(mockProcessMessage.mock.calls[0][0].attachments).toBe(attachments);
    });

    it('이번 턴에 이미지도 첨부도 없으면 싣지 않는다 — 위임이 이전 메시지를 볼 수 있게', async () => {
        await ChatRequestHandler.processChat(params());
        expect('attachments' in mockProcessMessage.mock.calls[0][0]).toBe(false);
    });
});

describe('processChat — 위임이 확정된 턴의 작업 게이트', () => {
    const delegation = () => ({ goalFrom: 'message', webSearchOn: false, prepare: jest.fn(async () => ({ webSearchContext: '미룬 검색' })) });

    it('사용자 메시지를 붙인 이미지와 함께 대화에 저장한 뒤에 맡긴다', async () => {
        const order: string[] = [];
        mockSaveUser.mockImplementationOnce(async () => { order.push('저장'); });
        mockProcessMessage.mockImplementationOnce(async () => { order.push('맡김'); return '맡겼습니다'; });
        const asked = params({ delegation: delegation(), message: '이 이미지로 pptx 파일을 만들어줘', images: [PNG_DATA_URL], taskApprovalPolicy: 'none' });
        await ChatRequestHandler.processChat(asked);
        expect(order).toEqual(['저장', '맡김']);
        expect(mockSaveUser).toHaveBeenCalledTimes(1);
        const saved = mockSaveUser.mock.calls[0];
        expect(saved[2]).toBe('이 이미지로 pptx 파일을 만들어줘');
        expect(saved.at(-1)).toEqual({ images: [PNG_DATA_URL] });
        expect(mockProcessMessage.mock.calls[0][0]).toMatchObject({ taskApprovalPolicy: 'none', delegation: { goalFrom: 'message' } });
        expect(mockSaveAssistant).toHaveBeenCalledTimes(1);
    });

    it('맡겼으면 작업을 제안하지 않는다', async () => {
        const result = await ChatRequestHandler.processChat(params({ delegation: delegation() }));
        expect(mockStartTaskGate.mock.calls.map(([input]) => input.delegated)).toEqual([true]);
        expect(result.taskSuggestion).toBeUndefined();
    });

    it('맡기지 못해 일반 경로로 답하면 그때부터 보통 턴으로 판정한다', async () => {
        const asked = delegation();
        mockProcessMessage.mockImplementationOnce(async (req: { delegation: { prepare: () => Promise<unknown> } }) => {
            expect(await req.delegation.prepare()).toEqual({ webSearchContext: '미룬 검색' });
            return '모델 답';
        });
        const result = await ChatRequestHandler.processChat(params({ delegation: asked }));
        expect(asked.prepare).toHaveBeenCalledTimes(1);
        expect(mockStartTaskGate.mock.calls.map(([input]) => input.delegated)).toEqual([true, false]);
        expect(result.taskSuggestion).toEqual({ pTrue: 0.9 });
    });

    it('위임이 확정되지 않은 턴은 한 번만 판정한다', async () => {
        await ChatRequestHandler.processChat(params());
        expect(mockStartTaskGate.mock.calls.map(([input]) => input.delegated)).toEqual([false]);
    });
});
