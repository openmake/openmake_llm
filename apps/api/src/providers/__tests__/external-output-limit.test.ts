/**
 * 외부 공급자의 호출 상한 — 사용자가 연결한 모델도 길이·시간에서 끝나고, 받은 글은 남고, 쓰다 만 도구 호출은 쓰지 않는다.
 */
let lines: (i: number) => string;
let upstreamAborted = false;
let sentBody = '';
function fakeFetch(_input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const signal = init?.signal as AbortSignal | undefined;
    sentBody = String(init?.body);
    let timer: NodeJS.Timeout;
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            let i = 0;
            timer = setInterval(() => controller.enqueue(new TextEncoder().encode(lines(i++))), 5);
            signal?.addEventListener('abort', () => {
                upstreamAborted = true;
                clearInterval(timer);
                try { controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' })); } catch { /* 이미 닫힘 */ }
            });
        },
        cancel() { upstreamAborted = true; clearInterval(timer); },
    });
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
}
jest.mock('../../security/ssrf-guard', () => ({ ...jest.requireActual('../../security/ssrf-guard'), createPinnedFetch: () => fakeFetch }));

import { MODEL_CALL_LIMITS } from '../../config/runtime-limits-model-call';
import { ChatGPTOAuthProvider } from '../chatgpt-oauth/provider';
import { OpenAICompatProvider } from '../openai-compat-provider';

const DEFAULTS = { ...MODEL_CALL_LIMITS };
beforeEach(() => { upstreamAborted = false; });
afterEach(() => { Object.assign(MODEL_CALL_LIMITS, DEFAULTS); });

const sse = (o: unknown): string => `data: ${JSON.stringify(o)}\n\n`;
const delta = (d: unknown): string => sse({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: d, finish_reason: null }] });
const compat = () => new OpenAICompatProvider({ providerId: 'gemini', apiKey: 'k', baseUrl: 'https://upstream.example.test/v1' });
const oauth = () => new ChatGPTOAuthProvider({
    session: { accessToken: 'a', refreshToken: 'r', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
    transportFactory: () => ({ baseURL: 'https://oauth.example.test/v1', fetch: fakeFetch }),
});
const tools = [{ type: 'function' as const, function: { name: 't', description: 'd', parameters: { type: 'object' as const, properties: {} } } }];
const call = (i: number): string => delta({ tool_calls: [{ index: 0, ...(i === 1 && { id: 'c', type: 'function' }), function: { ...(i === 1 && { name: 't' }), arguments: i === 1 ? '{"a":"' : `글 ${i} ` } }] });
const item = { type: 'function_call', id: 'f', call_id: 'c', name: 't', arguments: '' };

describe.each([
    ['OpenAI 호환 본문', compat, (i: number) => delta({ content: `글 ${i} ` }), /^글 0 글 1 /],
    ['OpenAI 호환 도구 인자', compat, (i: number) => (i === 0 ? delta({ content: '찾아볼게요' }) : call(i)), /^찾아볼게요$/],
    ['ChatGPT 본문', oauth, (i: number) => sse({ type: 'response.output_text.delta', delta: `글 ${i} ` }), /^글 0 글 1 /],
    ['ChatGPT 도구 인자', oauth, (i: number) => (i === 0 ? sse({ type: 'response.output_text.delta', delta: '찾아볼게요' })
        : i === 1 ? sse({ type: 'response.output_item.added', output_index: 1, item }) : sse({ type: 'response.function_call_arguments.delta', item_id: 'f', output_index: 1, delta: `글 ${i} ` })), /^찾아볼게요$/],
] as const)('%s이 끝없이 오면', (_name, make, chunk, text) => {
    it.each([['길이', { MAX_OUTPUT_TOKENS: 30 }, undefined], ['시간', { MAX_MS: 300 }, 'time_limit']] as const)('%s에서 끝난다', async (_by, limits, endedBy) => {
        Object.assign(MODEL_CALL_LIMITS, limits);
        lines = chunk;
        const [onToolCall, onUsage] = [jest.fn(), jest.fn()];
        const out = await make().streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm', tools }, { onToken: () => undefined, onToolCall, onUsage });
        expect(out).toMatchObject({ finishReason: 'length', usage: { finish_reason: 'length' } });
        expect(out.usage.ended_by).toBe(endedBy);
        expect([out.usage.completion_tokens, (out.usage.estimated_output_tokens ?? 0) > 10]).toEqual([undefined, true]);
        expect(out.content).toMatch(text);
        expect(out.toolCalls ?? []).toEqual([]);
        expect(onToolCall).not.toHaveBeenCalled();
        expect(onUsage).toHaveBeenLastCalledWith(out.usage);
        expect(upstreamAborted).toBe(true);
    });
});

it.each([['적지 않으면 공급자의 기본값', undefined, 4096], ['더 큰 값은 공통 상한까지', 90_000, 40_000], ['더 작은 값은 그대로', 300, 300]])('외부 모델에 청하는 길이 — %s', async (_name, maxTokens, expected) => {
    lines = (i) => (i === 0 ? delta({ content: '글' }) : 'data: [DONE]\n\n');
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 40);
    await compat().streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm', maxTokens, abortSignal: stop.signal }, {}).catch(() => undefined);
    expect(JSON.parse(sentBody)).toMatchObject({ max_tokens: expected });
});

it('사용자가 중지한 것은 길이로 끝난 것이 아니다', async () => {
    lines = (i) => delta({ content: `글 ${i} ` });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 80);
    const out = await compat().streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm', abortSignal: stop.signal }, {});
    expect([out.finishReason, out.usage.ended_by]).toEqual(['aborted', undefined]);
});
