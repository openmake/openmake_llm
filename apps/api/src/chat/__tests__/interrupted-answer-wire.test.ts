/**
 * 답이 끝나기 전에 끊긴 턴 — 실제 HTTP 상류의 조각이 실제 스트림 파서·공급자·도구 루프를 지나 저장 인자가 되기까지.
 * 추론의 흔적이 있던 턴은 본문 없이, 없던 턴은 받은 글 그대로 남는다. 막은 것: DB, 사용량 집계, 모델 선택 앞의 파이프라인(processMessage 는 그 끝의 스트림 호출만 한다).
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
import { LLMClient } from '../../llm/client';
import * as modelDefaults from '../../config/model-defaults';
import { LocalLLMProvider } from '../../providers/local-llm-provider';
import { ProviderError } from '../../providers/provider-errors';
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
async function turn(received: string, how: How, thinkingMode?: boolean) {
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
    const error = await ChatRequestHandler.processChat({
        message: '안녕', model: 'm1', userContext: { authenticatedUserId: 'u1', userRole: 'user', userId: 'u1' }, clusterManager: { getBestNode: () => undefined },
        clientMessageId: 'm-1', abortSignal: abort.signal, onToken: (t: string) => { shown.push(t); }, onSessionReady: (id: string) => { session = id; },
    } as unknown as ChatRequestParams).then(() => undefined, (e: Error) => e);
    return { error, shown: shown.join(''), session, saves: mockSaveAssistant.mock.calls.map(([id, , content, , , persist, thinking, meta]) => ({ id, content, persist, thinking, interrupted: meta?.interruptedAt instanceof Date })) };
}

/** 먼저 온 쪽이 끊은 까닭이 된다 */
const expectEndedBy = (error: unknown, how: How): void => {
    expect(error).toBeInstanceOf(Error);
    expect((error as { code?: string }).code === 'UPSTREAM_TIMEOUT').toBe(how !== 'stop');
};

describe.each(['stall', 'stop', 'stall-then-stop'] as const)('끝나기 전에 끊긴 턴(%s)', (how) => {
    it.each([
        ['추론을 켠 턴에서 본문으로 흘러온 생각이 닫히기 전에', ROLE + text('아직 답을 정하지 못했고 더 생각해 보면'), true, '', '아직 답을 정하지 못했고 더 생각해 보면'],
        ['추론 필드만 받고', ROLE + field('먼저 따져 보자'), undefined, '', '먼저 따져 보자'],
        ['추론을 켠 턴에서 추론 필드만 받고', ROLE + field('먼저 따져 보자'), true, '', '먼저 따져 보자'],
        ['추론 뒤 도구 인자를 쓰다가', ROLE + field('도구를 쓰자') + TOOL, undefined, '', '도구를 쓰자'],
        ['본문 뒤 도구 인자를 쓰다가', ROLE + field('도구를 쓰자') + text('파일을 쓸게요.') + TOOL, undefined, '파일을 쓸게요.', '도구를 쓰자'],
        ['추론을 켠 턴에서 본문만 쓰다가', ROLE + text('</think>여기까지'), true, '여기까지', undefined],
        ['추론을 켠 턴에서 닫는 태그를 코드로 적다가', ROLE + ['<think>표시는 `</thi', 'nk>` 뒤도 추론'].map(text).join(''), true, '` 뒤도 추론', '<think>표시는 `'],
        ['생각을 닫고 본문을 쓰다가', ROLE + text('생각했다</think>여기까지'), true, '여기까지', '생각했다'],
    ])('추론이 있던 턴: %s — 본문 없이 한 번만 저장한다', async (_name, received, thinkingMode, shown, thinking) => {
        const r = await turn(received, how, thinkingMode);
        expectEndedBy(r.error, how);
        expect(r.shown).toBe(shown);
        expect(r.saves).toEqual([{ id: 's-new-01', content: '', persist: true, thinking, interrupted: true }]);
        expect(r.session).toBe('s-new-01');
    });

    it.each([
        ['여는 태그를 쓰다가', ['<th'], ''],
        ['추론을 쓰다가', ['<th', 'ink>먼저 ', '따져 보자'], ''],
        ['추론을 닫고 답하다가', ['<th', 'ink>먼저 따져 보자</thi', 'nk>\n\n여기', '까지'], ''],
        ['닫는 태그만 오고 답하다가', ['먼저 따져 보자</think>', '여기까지'], ''],
        ['답한 뒤 다시 추론하다가', ['찾아볼게요.', '<think>도구를 ', '쓰자'], ''],
        ['닫는 태그를 쓰다가', ['먼저 따져 보자</th'], ''],
        ['닫는 태그를 코드로 설명하다가', ['종료 표시는 `</thi', 'nk>`입니다'], ''],
        ['코드 안의 태그 뒤에 글을 더 쓰다가', ['예시 `x </thi', 'nk> y` 끝'], ''],
        ['추론 안에서 닫는 태그를 코드로 적다가', ['답<think>표시 `</thi', 'nk>` 뒤도 추론'], ''],
        ['이름이 비슷한 태그와 비교식을 쓰다가', ['예시 <Think', 'Pad> 모델, if (x < thinking', 'Budget), 조건은 x < t'], '예시 <ThinkPad> 모델, if (x < thinkingBudget), 조건은 x < t'],
        ['태그 없이 답하다가', ['1 < 2 이고 `a<b`\n', '  여기까지 '], '1 < 2 이고 `a<b`\n  여기까지 '],
    ])('추론을 끈 턴에서 본문으로 태그가 온 경우: %s — 태그가 있으면 본문 없이, 없으면 받은 글 그대로 한 번 저장한다', async (_name, parts, content) => {
        const r = await turn(ROLE + parts.map(text).join(''), how);
        expectEndedBy(r.error, how);
        expect(r.saves).toEqual([{ id: 's-new-01', content, persist: true, thinking: undefined, interrupted: true }]);
    });
});

describe('추론의 흔적은 하나만 있어도 본문을 남기지 않는다', () => {
    afterEach(() => { jest.restoreAllMocks(); });
    type Callbacks = Parameters<LocalLLMProvider['streamChat']>[1];
    it.each<[string, boolean, (cb: Callbacks) => void, string]>([
        ['추론을 켜고 불렀다', true, () => undefined, ''],
        ['공급자가 태그를 떼어 냈다고 알렸다', false, (cb) => cb.onReasoning?.(), ''],
        ['추론 채널로 조각이 왔다', false, (cb) => cb.onThinking?.('생각'), ''],
        ['받은 글에 태그가 남았다', false, (cb) => cb.onToken?.('<think>'), ''],
        ['아무 흔적이 없다', false, () => undefined, '답입니다'],
    ])('%s', async (_name, thinkingMode, trace, content) => {
        jest.spyOn(LocalLLMProvider.prototype, 'streamChat').mockImplementation(async (_opts, callbacks) => {
            callbacks.onToken?.('답입니다');
            trace(callbacks);
            throw new ProviderError('UPSTREAM_TIMEOUT', '조용하다');
        });
        expect((await turn('', 'stall', thinkingMode)).saves).toMatchObject([{ content, interrupted: true }]);
    });

    it.each([
        ['추론 필드', field('생각'), 1],
        ['나누어 온 닫는 태그', text('생각</thi') + text('nk>답'), 1],
        ['흔적 없는 글', text('답 <ThinkPad>'), 0],
    ])('내부 모델의 공급자는 상류의 글을 나누기 전에 보고 알린다: %s', async (_name, received, times) => {
        chunks = ROLE + received + DONE;
        ends = true;
        const onReasoning = jest.fn();
        await new LocalLLMProvider(new LLMClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', timeout: 10_000 }))
            .streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm', thinking: false }, { onReasoning });
        expect(onReasoning).toHaveBeenCalledTimes(times);
    });
});

it.each([
    ['추론 필드로', field('답은 3 입니다.'), undefined],
    ['추론을 켠 턴에서 본문으로', text('답은 3 입니다.'), true],
])('끝까지 온 답이 추론뿐이면(%s) 지금처럼 그것을 답으로 쓴다', async (_name, received, thinkingMode) => {
    const r = await turn(ROLE + received + DONE, 'done', thinkingMode);
    expect(r.error).toBeUndefined();
    expect(r.shown).toBe('답은 3 입니다.');
    expect(r.saves).toMatchObject([{ content: '답은 3 입니다.', interrupted: false }]);
});

describe('추론을 켤지 정하지 않고 부른 호출이 본문을 쓰다가 끊기면', () => {
    const call = async (config: { model: string; providerId?: string }, received = ['하나 둘']): Promise<string[]> => {
        chunks = ROLE + received.map(text).join('');
        ends = false;
        const shown: string[] = [];
        await new LLMClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ...config })
            .chat([{ role: 'user', content: 'q' }], undefined, (t) => { if (t) shown.push(t); }, { stall: { firstChunkMs: 5000, idleMs: 100 } })
            .catch(() => undefined);
        return shown;
    };

    it('추론하지 않는 모델이면 받은 글이 본문이다', async () => {
        expect(await call({ model: 'm' })).toEqual(['하나 둘']);
    });

    it.each([['닫는 태그까지만', ['먼저 따져 보자</thi', 'nk>']], ['여는 태그와 쓰다 만 추론만', ['<th', 'ink>먼저 따져 보자']]])('추론하지 않는 모델로 알고 있어도 %s 왔으면 본문으로 쓰지 않는다', async (_name, received) => {
        expect(await call({ model: 'm' }, received)).toEqual([]);
    });

    it.each([['추론하는 모델이면', { model: 'thinks-1' }], ['외부 모델이면', { model: 'm', providerId: 'p' }]])('%s 생각일 수 있어 본문으로 쓰지 않는다', async (_name, config) => {
        jest.spyOn(modelDefaults, 'resolveLocalCapabilities').mockImplementation((id) => ({ toolCalling: true, thinking: id === 'thinks-1', vision: false, streaming: true }));
        expect(await call(config)).toEqual([]);
    });
});
