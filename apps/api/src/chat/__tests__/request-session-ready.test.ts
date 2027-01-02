/**
 * processChat 세션 확보 알림(onSessionReady) — 세션 확보·사용자 메시지 저장이 끝나면 모델 실행 전에
 * 세션 id 를 알린다. 첫 턴을 응답 완료 전에 중단해도 다음 요청이 같은 세션을 잇게 하는 근거다.
 * 실제 ChatRequestHandler.processChat 을 부르고 DB·모델 경계만 막는다.
 */
const mockEnsureSession = jest.fn();
const mockSaveUser = jest.fn();
const mockSaveAssistant = jest.fn();
const mockProcessMessage = jest.fn();
const mockToolPath = jest.fn();
const mockLoadStored = jest.fn();
const mockThinking = jest.fn(() => '');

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
jest.mock('../../data/message-images', () => ({ loadStoredMessageImages: (...a: unknown[]) => mockLoadStored(...a) }));
jest.mock('../../services/chat-service/thinking-summarizer', () => ({
    createThinkingSummarySession: () => ({ startFinal: async () => undefined, onThinking: () => undefined, getThinking: () => mockThinking() }),
}));

import { ChatRequestHandler } from '../request-handler';
import type { ChatRequestParams } from '../request-handler-types';
import { ProviderError } from '../../providers/provider-errors';

function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

const ready = jest.fn();
function params(over: Record<string, unknown> = {}): ChatRequestParams {
    return {
        message: '안녕',
        model: 'm1',
        userContext: { authenticatedUserId: 'u1', userRole: 'user', userId: 'u1' },
        clusterManager: { getBestNode: () => undefined },
        onToken: () => undefined,
        onSessionReady: (id: string) => ready(id),
        ...over,
    } as unknown as ChatRequestParams;
}

beforeEach(() => {
    jest.clearAllMocks();
    mockEnsureSession.mockImplementation(async (sid?: string) => sid ?? 's-new-0001');
    mockSaveUser.mockResolvedValue(undefined);
    mockSaveAssistant.mockResolvedValue('msg-1');
    mockProcessMessage.mockResolvedValue('응답');
    mockLoadStored.mockImplementation(async (_sid: string, addrs: Array<{ messageId: number; index: number }>) =>
        new Map(addrs.map((a) => [`${a.messageId}:${a.index}`, `data:image/png;base64,LOADED${a.messageId}`])));
});

describe('processChat onSessionReady', () => {
    it('publishes_session_after_user_persist_before_model_completion', async () => {
        const save = deferred<void>();
        const model = deferred<string>();
        mockSaveUser.mockReturnValue(save.promise);
        mockProcessMessage.mockReturnValue(model.promise);

        const run = ChatRequestHandler.processChat(params());
        await flush();
        expect(mockSaveUser).toHaveBeenCalledTimes(1);
        expect(ready).toHaveBeenCalledTimes(0); // 저장 전에는 알리지 않는다

        save.resolve();
        await flush();
        expect(mockProcessMessage).toHaveBeenCalledTimes(1); // 모델은 아직 응답 중
        expect(ready).toHaveBeenCalledTimes(1);
        expect(ready).toHaveBeenCalledWith('s-new-0001');
        expect(ready.mock.invocationCallOrder[0]).toBeLessThan(mockProcessMessage.mock.invocationCallOrder[0]);

        model.resolve('응답');
        const result = await run;
        expect(result.sessionId).toBe('s-new-0001');
        expect(ready).toHaveBeenCalledTimes(1);
    });

    it('기존 세션도 같은 id 로 한 번 알린다', async () => {
        await ChatRequestHandler.processChat(params({ sessionId: 's-existing-01' }));
        expect(mockEnsureSession.mock.calls[0][0]).toBe('s-existing-01');
        expect(ready).toHaveBeenCalledTimes(1);
        expect(ready).toHaveBeenCalledWith('s-existing-01');
    });

    it('saveHistory=false 여도 본문 미저장 정책은 그대로이고 저장 경로 성공 뒤 id 를 알린다', async () => {
        await ChatRequestHandler.processChat(params({ saveHistory: false }));
        expect(mockSaveUser.mock.calls[0][4]).toBe(false); // persistContent
        expect(ready).toHaveBeenCalledTimes(1);
        expect(ready).toHaveBeenCalledWith('s-new-0001');
    });

    it('사용자 메시지 저장에 유입 처리한 이미지를 넘긴다(225 — 저장 이미지 경로는 빠진 뒤)', async () => {
        const DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';
        await ChatRequestHandler.processChat(params({ images: [DATA_URL, '/api/chat/sessions/s/messages/1/images/0'] }));
        expect(mockSaveUser.mock.calls[0][6]).toEqual({ images: [DATA_URL] });
        expect(mockProcessMessage.mock.calls[0][0].images).toEqual([DATA_URL]);
    });

    it('다시 연 대화의 이력 이미지: 세션 확보 뒤 요청 세션의 저장 경로만 읽어 history 에 싣고, 모델에 저장 경로는 가지 않는다', async () => {
        const DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';
        await ChatRequestHandler.processChat(params({
            sessionId: 's-existing-01',
            images: [DATA_URL],
            history: [
                { role: 'user', content: '이 사진', images: ['/api/chat/sessions/s-existing-01/messages/5/images/0', '/api/chat/sessions/s-other/messages/6/images/0'] },
                { role: 'assistant', content: '고양이' },
            ],
        }));
        expect(mockLoadStored).toHaveBeenCalledTimes(1);
        expect(mockLoadStored.mock.calls[0][0]).toBe('s-existing-01');
        expect(mockLoadStored.mock.calls[0][1]).toEqual([{ sessionId: 's-existing-01', messageId: 5, index: 0 }]);
        expect(mockEnsureSession.mock.invocationCallOrder[0]).toBeLessThan(mockLoadStored.mock.invocationCallOrder[0]);
        const sent = mockProcessMessage.mock.calls[0][0];
        expect(sent.history[0].images).toEqual(['data:image/png;base64,LOADED5']);
        expect(sent.images).toEqual([DATA_URL]);
        expect(JSON.stringify(sent.history)).not.toContain('/api/chat/sessions/');
    });

    it('비소유 세션 접근 거부면 알림·저장·모델 실행이 없다(이력 저장 이미지도 읽지 않는다)', async () => {
        mockEnsureSession.mockRejectedValue(new Error('SESSION_ACCESS_DENIED'));
        await expect(ChatRequestHandler.processChat(params({
            sessionId: 's-other-user',
            history: [{ role: 'user', content: 'q', images: ['/api/chat/sessions/s-other-user/messages/5/images/0'] }],
        }))).rejects.toMatchObject({ statusCode: 403, code: 'session_forbidden' });
        expect(mockLoadStored).not.toHaveBeenCalled();
        expect(ready).not.toHaveBeenCalled();
        expect(mockSaveUser).not.toHaveBeenCalled();
        expect(mockProcessMessage).not.toHaveBeenCalled();
    });

    it('사용자 메시지 저장이 실패하면 알림·모델 실행이 없고 오류는 그대로 올라간다', async () => {
        mockSaveUser.mockRejectedValue(new Error('db down'));
        await expect(ChatRequestHandler.processChat(params())).rejects.toThrow('db down');
        expect(ready).not.toHaveBeenCalled();
        expect(mockProcessMessage).not.toHaveBeenCalled();
    });

    it('저장 대기 중 중단되면 저장이 끝나도 늦은 id 를 알리지 않고 모델도 시작하지 않는다(ABORTED)', async () => {
        const save = deferred<void>();
        mockSaveUser.mockReturnValue(save.promise);
        const controller = new AbortController();

        const run = ChatRequestHandler.processChat(params({ abortSignal: controller.signal }));
        await flush();
        controller.abort();
        save.resolve();

        await expect(run).rejects.toThrow('ABORTED');
        expect(ready).not.toHaveBeenCalled();
        expect(mockProcessMessage).not.toHaveBeenCalled();
    });

    it('지원하지 않는 이미지 주소 형식은 저장·모델 실행 전에 400 으로 거부한다', async () => {
        await expect(ChatRequestHandler.processChat(params({ images: ['file:///x'] })))
            .rejects.toMatchObject({ name: 'ChatRequestError', statusCode: 400, code: 'inbound_image_unsupported_scheme' });
        expect(mockEnsureSession).not.toHaveBeenCalled();
        expect(mockSaveUser).not.toHaveBeenCalled();
        expect(mockProcessMessage).not.toHaveBeenCalled();
        expect(ready).not.toHaveBeenCalled();
    });

    it('자체 tools 경로도 도구 실행 전에 알린다', async () => {
        mockToolPath.mockResolvedValue({ response: '', sessionId: 's-new-0001', finish_reason: 'stop' });
        await ChatRequestHandler.processChat(params({ tools: [{ type: 'function', function: { name: 'f', parameters: {} } }] }));
        expect(ready).toHaveBeenCalledWith('s-new-0001');
        expect(ready.mock.invocationCallOrder[0]).toBeLessThan(mockToolPath.mock.invocationCallOrder[0]);
    });
});

describe('processChat 중단된 턴 — 답 행도 남긴다', () => {
    const FAR = { clientMessageId: 'm-1', sessionId: 's-existing-01' };

    it('받은 데까지의 글·추론을 "중단됨" 상태로 저장하고 중단을 그대로 알린다', async () => {
        const abort = new AbortController();
        mockThinking.mockReturnValue('생각한 것');
        mockProcessMessage.mockImplementation(async (_req: unknown, onToken: (t: string) => void) => {
            onToken('여기까지 <artifact id="a1" type="text/html" title="t">태그</artifact>');
            abort.abort();
            throw new Error('ABORTED');
        });
        const before = Date.now();
        await expect(ChatRequestHandler.processChat(params({ ...FAR, abortSignal: abort.signal }))).rejects.toThrow('ABORTED');
        expect(mockSaveAssistant).toHaveBeenCalledTimes(1);
        const [sid, , content, , , persist, thinking, meta] = mockSaveAssistant.mock.calls[0];
        expect([sid, content.trim(), persist, thinking]).toEqual(['s-existing-01', '여기까지', true, '생각한 것']);
        expect(meta).toMatchObject({ clientMessageId: 'm-1' });
        expect(meta.interruptedAt.getTime()).toBeGreaterThanOrEqual(before);
    });

    it.each([['글을 쓰다가', '여기까지'], ['답이 시작되기 전에', '']])('모델이 %s 조용해 앱이 끊은 턴은 본문 없이 한 번 저장하고, 그 오류를 그대로 알린다', async (_name, text) => {
        mockThinking.mockReturnValue('생각한 것');
        const stalled = new ProviderError('UPSTREAM_TIMEOUT', '모델 무응답 시한 초과 (idle, 60000ms)');
        mockProcessMessage.mockImplementation(async (_req: unknown, onToken: (t: string) => void) => { if (text) onToken(text); throw stalled; });
        const before = Date.now();
        // 새 대화의 첫 턴이어도 남긴다 — 중지와 같다
        await expect(ChatRequestHandler.processChat(params({ clientMessageId: 'm-1', abortSignal: new AbortController().signal }))).rejects.toBe(stalled);
        expect(mockSaveAssistant).toHaveBeenCalledTimes(1);
        const [, , content, , , persist, thinking, meta] = mockSaveAssistant.mock.calls[0];
        expect([content, persist, thinking]).toEqual(['', true, undefined]);
        expect(meta).toMatchObject({ clientMessageId: 'm-1' });
        expect(meta.interruptedAt.getTime()).toBeGreaterThanOrEqual(before);
    });

    it('그 밖의 오류로 끝난 턴은 중단으로 저장하지 않는다', async () => {
        mockProcessMessage.mockImplementation(async (_req: unknown, onToken: (t: string) => void) => { onToken('여기까지'); throw new ProviderError('UPSTREAM_ERROR', 'boom'); });
        await expect(ChatRequestHandler.processChat(params({ ...FAR }))).rejects.toThrow('boom');
        expect(mockSaveAssistant).not.toHaveBeenCalled();
    });

    it('답이 시작되기 전에 중단되면 빈 본문으로 남긴다 — 추론을 본문으로 올리지 않는다', async () => {
        const abort = new AbortController();
        mockThinking.mockReturnValue('생각만 했다');
        // 공급자가 중단을 자기 오류로 바꿔 던져도 신호로 판정한다
        mockProcessMessage.mockImplementation(async () => { abort.abort(); throw new Error('LLM 호출이 중단되었습니다'); });
        await expect(ChatRequestHandler.processChat(params({ ...FAR, abortSignal: abort.signal }))).rejects.toThrow();
        expect(mockSaveAssistant.mock.calls[0][2]).toBe('');
        expect(mockSaveAssistant.mock.calls[0][6]).toBe('생각만 했다');
    });

    it('사용자 메시지를 저장하는 사이 중단돼도 답 행을 남긴다', async () => {
        const abort = new AbortController();
        mockSaveUser.mockImplementation(async () => { abort.abort(); });
        await expect(ChatRequestHandler.processChat(params({ ...FAR, abortSignal: abort.signal }))).rejects.toThrow('ABORTED');
        expect(mockProcessMessage).not.toHaveBeenCalled();
        expect(mockSaveAssistant).toHaveBeenCalledTimes(1);
    });

    it('본문을 저장하지 않는 대화면 그 정책 그대로이고, 저장이 실패해도 중단은 중단이다', async () => {
        const abort = new AbortController();
        mockProcessMessage.mockImplementation(async () => { abort.abort(); throw new Error('ABORTED'); });
        mockSaveAssistant.mockRejectedValue(new Error('db'));
        await expect(ChatRequestHandler.processChat(params({ ...FAR, abortSignal: abort.signal, saveHistory: false }))).rejects.toThrow('ABORTED');
        expect(mockSaveAssistant.mock.calls[0][5]).toBe(false);
    });

    it('중단이 아닌 오류는 여기서 저장하지 않는다', async () => {
        mockProcessMessage.mockRejectedValue(new Error('upstream'));
        await expect(ChatRequestHandler.processChat(params({ ...FAR, abortSignal: new AbortController().signal }))).rejects.toThrow('upstream');
        expect(mockSaveAssistant).not.toHaveBeenCalled();
    });
});
