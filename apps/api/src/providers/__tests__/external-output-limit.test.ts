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

describe('길이로 끝난 외부 답의 추론 태그', () => {
    const done = (finish: string) => sse({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: finish }] }) + 'data: [DONE]\n\n';
    const answer = async (text: string, finish: string) => {
        const stop = new AbortController();
        lines = (i) => (i === 0 ? delta({ content: text }) + done(finish) : '');
        const out = await compat().streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm', abortSignal: stop.signal }, {});
        return out.content;
    };
    it.each([
        ['닫히지 않은 태그부터 뺀다', '앞 답\n<think>생각하는', 'length', '앞 답'],
        ['추론만 왔으면 비운다', '<think>생각하는', 'length', ''],
        ['닫힌 뒤 다시 연 것만 뺀다', '<think>가</think>답 <think>나', 'length', '<think>가</think>답'],
        ['닫힌 태그는 그대로', '<think>가</think>답', 'length', '<think>가</think>답'],
        ['코드로 적은 태그는 그대로', '태그는 `<think>` 입니다', 'length', '태그는 `<think>` 입니다'],
        ['끝까지 온 답은 그대로', '앞 답\n<think>생각하는', 'stop', '앞 답\n<think>생각하는'],
    ])('%s', async (_name, text, finish, expected) => { expect(await answer(text, finish)).toBe(expected); });

    it('공통 상한이 끝낸 답도 같다', async () => {
        MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS = 30;
        lines = (i) => delta({ content: i === 0 ? '앞 답 <think>' : `생각 ${i} ` });
        const out = await compat().streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm' }, {});
        expect([out.finishReason, out.content]).toEqual(['length', '앞 답']);
    });
});

it('ChatGPT — 길이로 끝나면 완료가 확인된 호출만 온전하다', async () => {
    const added = (id: string) => sse({ type: 'response.output_item.added', item: { type: 'function_call', id, call_id: `c-${id}`, name: 't', arguments: '' } });
    const args = (id: string, d: string) => sse({ type: 'response.function_call_arguments.delta', item_id: id, delta: d });
    const all = (reason: string | null) => added('a') + added('b') + args('a', '{"q":1}') + args('b', '{"q":2}')
        + sse({ type: 'response.output_item.done', item: { type: 'function_call', id: 'b', call_id: 'c-b', name: 't', arguments: '{"q":2}' } })
        + sse({ type: reason ? 'response.incomplete' : 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 }, ...(reason && { incomplete_details: { reason } }) } }) + 'data: [DONE]\n\n';
    const invalid = async (reason: string | null) => {
        lines = (i) => (i === 0 ? all(reason) : '');
        const out = await oauth().streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm', tools }, {});
        return out.toolCalls?.map((c) => [c.id, c.argumentsInvalid === true]);
    };
    expect(await invalid('max_output_tokens')).toEqual([['c-a', true], ['c-b', false]]);
    expect(await invalid(null)).toEqual([['c-a', false], ['c-b', false]]);
});
