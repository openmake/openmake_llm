/**
 * 답이 끝나기 전에 끊긴 턴 — 실제 HTTP 상류의 조각이 실제 스트림 파서·공급자·도구 루프를 지나 저장 인자가 되기까지.
 * 모델이 조용해 앱이 끊은 턴은 본문 없이, 사용자가 중지한 턴은 받은 글과 함께 남는다. 막은 것: DB, 사용량 집계, 모델 선택 앞의 파이프라인(processMessage 는 그 끝의 스트림 호출만 한다).
 */
process.env.LLM_STREAM_IDLE_TIMEOUT_MS = '250';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

const mockEnsureSession = jest.fn();
const mockSaveAssistant = jest.fn();
const mockProcessMessage = jest.fn();
let thought = '';

jest.mock('../../utils/logger', () => ({ createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }) }));
jest.mock('../../llm/user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: async () => undefined }));
jest.mock('../../llm/request-metrics', () => ({ recordLlmRequestMetric: jest.fn(), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../request-persistence', () => ({
    ensureSession: (...a: unknown[]) => mockEnsureSession(...a),
    saveUserMessage: async () => undefined,
    saveAssistantMessage: (...a: unknown[]) => mockSaveAssistant(...a),
}));
jest.mock('../../services/ChatService', () => ({
    ChatService: jest.fn().mockImplementation(() => ({
        processMessage: (...a: unknown[]) => mockProcessMessage(...a),
        getDelegatedTasks: () => [],
    })),
}));
jest.mock('../tool-calling-path', () => ({ handleToolCallingPath: jest.fn() }));
jest.mock('../../cluster/manager', () => ({}));
jest.mock('../../llm', () => ({ ...jest.requireActual('../../llm'), createClient: () => ({ model: 'engine-m' }) }));
jest.mock('../profile-resolver', () => ({ buildExecutionPlan: () => ({ resolvedEngine: 'engine-m' }) }));
jest.mock('../slash-command', () => ({ applySlashCommand: async (m: string) => m, languageDetectionInput: (r: string) => r }));
jest.mock('../../services/chat-service/language-resolver', () => ({ resolveLanguagePolicy: () => undefined }));
jest.mock('../fast-path-detector', () => ({ detectFastPath: () => ({ matched: false }) }));
jest.mock('../task-gate-session', () => ({ buildTaskGateSessionInput: () => ({}), startTaskGateSession: () => ({ finish: () => undefined }) }));
jest.mock('../../services/chat-service/history-summary-cache', () => ({ historySummaryCache: { get: () => null } }));
jest.mock('../history-presummary', () => ({ scheduleHistoryPresummary: () => undefined }));
jest.mock('../../providers/provider-router', () => ({ ProviderRouter: jest.fn() }));
jest.mock('../../data/repositories/external-keys-repo', () => ({ ExternalKeysRepository: jest.fn() }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: async () => ({ rows: [] }) }) }));
jest.mock('../../data/conversation-db', () => ({ getConversationDB: () => ({}) }));
jest.mock('../request-artifacts', () => ({
    persistResponseArtifacts: async (r: string) => ({ cleanedResponse: r, extractedArtifacts: [] }),
}));
jest.mock('../request-branch-meta', () => ({ validateBranchMeta: async () => undefined }));
jest.mock('../../data/message-images', () => ({ loadStoredMessageImages: async () => [] }));
jest.mock('../../services/chat-service/thinking-summarizer', () => ({
    createThinkingSummarySession: () => ({ startFinal: async () => undefined, onThinking: (t: string) => { thought += t; }, getThinking: () => thought }),
}));

import { ChatRequestHandler } from '../request-handler';
import type { ChatRequestParams } from '../request-handler-types';
import { MODEL_CALL_LIMITS } from '../../config/runtime-limits-model-call';
import { LLMClient } from '../../llm/client';
import { getOutputLimitNotice } from '../../prompts/chat-output-limit';
import { LocalLLMProvider } from '../../providers/local-llm-provider';
import { streamFromExternalProvider } from '../../services/chat-service/external-fallback';

type Args = Parameters<typeof streamFromExternalProvider>;
const sse = (delta: unknown, finish: string | null = null): string =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const field = (text: string): string => sse({ reasoning_content: text });
const text = (content: string): string => sse({ content });
const ROLE = sse({ role: 'assistant', content: '' });
const TOOL = sse({ tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: 'write', arguments: '{"a":"쓰다 만 인자' } }] });
const DONE = `${sse({}, 'stop')}data: [DONE]\n\n`;

let chunks = '';
let ends = false;
let onServed: () => void = () => undefined;
const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (ends) res.end(chunks); else res.write(chunks);
    onServed();
});
beforeAll(async () => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); });
afterAll(() => { server.closeAllConnections(); server.close(); });

type How = 'stall' | 'stop' | 'stall-then-stop' | 'done';
/**
 * 한 턴 — 조각을 보낸 뒤 상류가 조용해진다. stop 은 사용자가 먼저 중지하고 공급자가 늦게 멈추는 사이 시한이 지난다.
 * stall-then-stop 은 시한으로 끊긴 뒤 저장하기 전에 사용자가 중지한다.
 */
async function turn(received: string, how: How, thinkingMode?: boolean, extra: Partial<ChatRequestParams> = {}) {
    chunks = received;
    ends = how === 'done';
    thought = '';
    const abort = new AbortController();
    onServed = () => { if (how === 'stop') setTimeout(() => abort.abort(), 40); };
    mockEnsureSession.mockReset().mockResolvedValue('s-new-01');
    mockSaveAssistant.mockReset().mockResolvedValue(undefined);
    mockProcessMessage.mockReset().mockImplementation(async (req: Record<string, unknown>, onToken: (t: string) => void, ...rest: unknown[]) => {
        const onThinking = rest[4] as (t: string) => void;
        const provider = new LocalLLMProvider(new LLMClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', timeout: 10_000 }));
        jest.spyOn(provider, 'getCapabilities').mockReturnValue({ ...provider.getCapabilities('m'), thinking: true });
        return streamFromExternalProvider(
            { currentUserContext: { userId: 'u1', role: 'user' }, allowedTools: [], providerRouter: { resolve: jest.fn(), getExternalKeysRepo: () => ({}) } } as unknown as Args[0],
            { providerId: 'local-llm', modelId: 'm', fullId: 'local-llm:m', provider } as unknown as Args[1],
            { ...req, message: 'q', userId: 'u1', userRole: 'user', thinkingMode } as unknown as Args[2],
            (t, thinking) => { if (thinking) onThinking(thinking); else onToken(t); },
        ).finally(async () => {
            if (how === 'stop') await new Promise((done) => setTimeout(done, 300));
            if (how === 'stall-then-stop') abort.abort();
        });
    });
    const shown: string[] = [];
    let session = '';
    let finish: string | undefined;
    const error = await ChatRequestHandler.processChat({
        message: '안녕', model: 'm1', userContext: { authenticatedUserId: 'u1', userRole: 'user', userId: 'u1' }, clusterManager: { getBestNode: () => undefined },
        clientMessageId: 'm-1', abortSignal: abort.signal, onToken: (t: string) => { shown.push(t); }, onSessionReady: (id: string) => { session = id; }, ...extra,
    } as unknown as ChatRequestParams).then((out) => { finish = out.finish_reason; return undefined; }, (e: Error) => e);
    return { error, finish, shown: shown.join(''), session, saves: mockSaveAssistant.mock.calls.map(([id, , content, , , persist, thinking, meta]) => ({ id, content, persist, thinking, interrupted: meta?.interruptedAt instanceof Date })) };
}

const CASES = [
    ['본문을 쓰다가', ROLE + text('여기까지'), undefined, '여기까지'],
    ['답이 시작되기 전에', ROLE, undefined, ''],
    ['추론 필드만 받고', ROLE + field('먼저 따져 보자'), undefined, '먼저 따져 보자'],
    ['추론 필드 뒤 본문을 쓰다가', ROLE + field('먼저 따져 보자') + text('여기까지'), true, '여기까지'],
    ['본문 뒤 도구 인자를 쓰다가', ROLE + text('파일을 쓸게요.') + TOOL, undefined, '파일을 쓸게요.'],
] as const;

describe.each(['stall', 'stall-then-stop'] as const)('모델이 조용해 끊긴 턴(%s)', (how) => {
    it.each(CASES)('%s — 화면에 나간 글이 있어도 빈 "중단됨" 을 한 번만 저장한다', async (_name, received, thinkingMode, shown) => {
        const r = await turn(received, how, thinkingMode);
        expect((r.error as { code?: string }).code).toBe('UPSTREAM_TIMEOUT');
        expect(r.shown).toBe(shown);
        expect(r.saves).toEqual([{ id: 's-new-01', content: '', persist: true, thinking: undefined, interrupted: true }]);
        expect(r.session).toBe('s-new-01');
    });
});

it('기존 대화에도 같게 남기고, 기록을 남기지 않는 대화는 본문 저장을 끈 채로 넘긴다', async () => {
    expect((await turn(ROLE + text('여기까지'), 'stall', undefined, { sessionId: 's-old-01' })).saves).toMatchObject([{ content: '', persist: true, interrupted: true }]);
    expect((await turn(ROLE + text('여기까지'), 'stall', undefined, { saveHistory: false })).saves).toMatchObject([{ content: '', persist: false, interrupted: true }]);
});

it('사용자가 먼저 중지한 턴은 시한이 지나도 받은 글을 한 번만 저장한다', async () => {
    const r = await turn(ROLE + text('여기까지'), 'stop');
    expect((r.error as { code?: string }).code).not.toBe('UPSTREAM_TIMEOUT');
    expect(r.saves).toEqual([{ id: 's-new-01', content: '여기까지', persist: true, thinking: undefined, interrupted: true }]);
});

it.each([
    ['추론 필드만', field, undefined],
    ['추론을 켠 턴에서 본문으로 흘러온 생각만', text, true],
    ['추론을 끈 턴에서 여는 태그로 시작한 생각만', (t: string) => text(`<think>${t}`), undefined],
])('%s 쓰다가 출력 상한에 닿으면 생각은 본문이 되지 않고 안내만 저장한다', async (_name, wrap, thinkingMode) => {
    const before = MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS;
    MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS = 20;
    try {
        const r = await turn(ROLE + wrap(Array.from({ length: 200 }, (_, i) => `생각 ${i} `).join('')), 'stall', thinkingMode);
        expect(r.error).toBeUndefined();
        expect(r.saves).toHaveLength(1);
        expect(r.saves[0].content).toMatch(/^답이 길이 상한에 닿아[^\n]*$/);
        expect(r.saves[0].interrupted).toBe(false);
    } finally { MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS = before; }
});

it.each([
    ['추론 필드만', field('생각'), undefined],
    ['추론을 켠 턴에서 본문으로 흘러온 생각만', text('생각'), true],
    ['여는 태그로 시작한 생각만', text('<think>생각'), undefined],
])('%s 온 답을 상류가 길이로 끝내도 생각은 본문이 되지 않는다', async (_name, received, thinkingMode) => {
    const r = await turn(`${ROLE}${received}${sse({}, 'length')}data: [DONE]\n\n`, 'done', thinkingMode);
    expect(r.saves).toHaveLength(1);
    expect(r.saves[0].content).toMatch(/^답이 길이 상한에 닿아[^\n]*$/);
});

it('길이로 끝난 답의 본문은 안내와 함께 저장한다', async () => {
    const r = await turn(`${ROLE}${field('생각')}${text('여기까지')}${sse({}, 'length')}data: [DONE]\n\n`, 'done', true);
    expect(r.saves[0].content).toMatch(/^여기까지\n\n답이 길이 상한에/);
    expect(r.finish).toBe('length');
});

it('앞 답에 붙은 안내는 다음 턴의 모델에 보내지 않는다', async () => {
    const history = [{ role: 'user', content: '질문' }, { role: 'assistant', content: `앞 답\n\n${getOutputLimitNotice('length', 'ko')}` }];
    const r = await turn(`${ROLE}${text('이어서')}${DONE}`, 'done', undefined, { history } as Partial<ChatRequestParams>);
    expect(r.finish).toBe('stop');
    expect((mockProcessMessage.mock.calls[0][0] as { history: unknown }).history).toMatchObject([history[0], { role: 'assistant', content: '앞 답' }]);
});

it('끝까지 온 답은 그대로 저장한다', async () => {
    expect((await turn(ROLE + text('답은 3 입니다.') + DONE, 'done')).saves).toMatchObject([{ content: '답은 3 입니다.', interrupted: false }]);
});
