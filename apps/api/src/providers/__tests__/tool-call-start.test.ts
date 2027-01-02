/**
 * 첫 도구 호출 조각이 왔다는 신호(onToolCallStart) — 추론만 이어지는 호출의 상한(chat-service/thinking-cap)이 이 신호로 세기를 멈춘다.
 * 인자가 다 오기 전에, 응답당 한 번만 와야 한다. 공급자 세 갈래(외부 OpenAI 호환·로컬 LLMClient·ChatGPT 구독)를 모두 본다.
 */
import type * as ClientModule from '../../llm/client';
import type * as LocalProviderModule from '../local-llm-provider';
import type { ChatStreamCallbacks } from '../i-provider';
import { OpenAICompatProvider } from '../openai-compat-provider';
import { ChatGPTOAuthProvider } from '../chatgpt-oauth/provider';
import { ResponsesStreamCollector, type ResponsesStreamEvent } from '../chatgpt-oauth/responses-mapping';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../__tests__/utils/llm-fixture-server';

jest.mock('../../llm/model-pool', () => ({ selectModelByCapacityExact: async () => ({ model: 'm', source: 'manual' }), estimateTokens: () => 1, estimateMessageTokens: () => 1 }));
jest.mock('../../llm/user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: async () => undefined }));
jest.mock('../../llm/request-metrics', () => ({ recordLlmRequestMetric: jest.fn(), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: async () => ({ rows: [] }) }) }));

const { createClient } = require('../../llm/client') as typeof ClientModule;
const { LocalLLMProvider } = require('../local-llm-provider') as typeof LocalProviderModule;

const thought = (reasoning_content: string) => sseChunk({ reasoning_content });
const call = (index: number, args: string, name?: string) => sseChunk({ tool_calls: [{ index, ...(name ? { id: `c${index}`, type: 'function' } : {}), function: { ...(name ? { name } : {}), arguments: args } }] });
const WITH_TOOLS: FixtureReply = { kind: 'stream', chunks: [thought('가'), call(0, '{"q":', 'a'), thought('나'), call(0, '1}'), call(1, '{}', 'b'), sseChunk({}, { finish_reason: 'tool_calls' })] };
const TEXT_ONLY: FixtureReply = { kind: 'stream', chunks: [thought('가'), sseChunk({ content: '답' }), sseChunk({}, { finish_reason: 'stop' })] };

let fixture: LlmFixture;
let reply: FixtureReply;
beforeAll(async () => { fixture = await startLlmFixture(() => reply); });
afterAll(async () => { await fixture.close(); });

/** 콜백이 온 순서 */
function recorder(): { events: string[]; callbacks: ChatStreamCallbacks } {
    const events: string[] = [];
    return { events, callbacks: { onToken: (t) => { events.push(`글:${t}`); }, onThinking: (t) => { events.push(`추론:${t}`); }, onToolCallStart: () => { events.push('도구 시작'); } } };
}

const providers = {
    '외부 OpenAI 호환': () => new OpenAICompatProvider({
        providerId: 'ext-a', apiKey: 'fixture-user-key', baseUrl: 'https://unused.example/v1',
        gateway: { url: fixture.baseURL.replace(/\/v1$/, ''), masterKey: 'fixture-master', modelPrefix: 'ext-a' },
    }),
    로컬: () => new LocalLLMProvider(createClient({ model: 'm', baseUrl: fixture.baseURL })),
};

describe.each(Object.entries(providers))('%s', (_name, make) => {
    const stream = async (r: FixtureReply) => {
        reply = r;
        const { events, callbacks } = recorder();
        await make().streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm', tools: [{ type: 'function', function: { name: 'a', description: 'd', parameters: { type: 'object', properties: {} } } }] }, callbacks);
        return events;
    };

    it('첫 조각에서 한 번 알리고, 그 뒤 추론·둘째 호출에는 다시 알리지 않는다', async () => {
        expect(await stream(WITH_TOOLS)).toEqual(['추론:가', '도구 시작', '추론:나']);
    });

    it('도구를 부르지 않은 응답에는 알리지 않는다', async () => {
        expect(await stream(TEXT_ONLY)).toEqual(['추론:가', '글:답']);
    });
});

it.each(Object.entries(providers))('%s — 조각마다 그 조각의 글보다 먼저 알린다', async (_name, make) => {
    reply = TEXT_ONLY;
    const { events, callbacks } = recorder();
    await make().streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm' }, { ...callbacks, onChunk: () => { events.push('조각'); } });
    expect(events.slice(0, 5)).toEqual(['조각', '추론:가', '조각', '글:답', '조각']);
});

it('ChatGPT 구독 — 조각마다 그 조각의 글보다 먼저 알린다', async () => {
    const sse = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
    const body = sse({ type: 'response.output_text.delta', delta: '답' }) + sse({ type: 'response.function_call_arguments.delta', item_id: 'f', output_index: 1, delta: '{' })
        + sse({ type: 'response.completed', response: { id: 'r', status: 'completed', output: [] } });
    const provider = new ChatGPTOAuthProvider({
        session: { accessToken: 'a', refreshToken: 'r', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
        transportFactory: () => ({ baseURL: 'https://oauth.example.test/v1', fetch: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }) }),
    });
    const { events, callbacks } = recorder();
    await provider.streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm' }, { ...callbacks, onChunk: () => { events.push('조각'); } });
    expect(events).toEqual(['조각', '글:답', '조각', '조각']);
});

it('ChatGPT 구독 — 함수 호출 항목이 생길 때 한 번 알린다', () => {
    const { events, callbacks } = recorder();
    const collector = new ResponsesStreamCollector();
    const stream = [
        { type: 'response.reasoning_summary_text.delta', delta: '가' },
        { type: 'response.output_item.added', item: { type: 'function_call', id: 'f1', call_id: 'c1', name: 'a' } },
        { type: 'response.reasoning_summary_text.delta', delta: '나' },
        { type: 'response.output_item.added', item: { type: 'function_call', id: 'f2', call_id: 'c2', name: 'b' } },
    ] as ResponsesStreamEvent[];
    for (const e of stream) collector.handleEvent(e, callbacks);
    expect(events).toEqual(['추론:가', '도구 시작', '추론:나']);
});
