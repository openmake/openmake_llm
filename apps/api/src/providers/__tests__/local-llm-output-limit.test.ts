/**
 * 모델 호출 하나의 상한 — 실제 HTTP 상류가 조각을 끝없이 보내도 길이·시간·되풀이에서 끝난다. 오류가 아니라 길이로 끝난 답이고, 받은 글은 남고, 쓰다 만 도구 호출은 쓰지 않는다.
 */
process.env.LLM_STREAM_IDLE_TIMEOUT_MS = '300';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

const metric = jest.fn();
const settle = jest.fn(async () => undefined);
jest.mock('../../llm/user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: (...a: unknown[]) => settle(...a as []) }));
jest.mock('../../llm/request-metrics', () => ({ recordLlmRequestMetric: (...a: unknown[]) => metric(...a), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));
jest.mock('../local-llm-fallback', () => ({ tryFallbackAfterFailure: jest.fn(() => ({ fallbackModelId: 'm2' })) }));

import { LLMClient } from '../../llm/client';
import { MODEL_CALL_LIMITS } from '../../config/runtime-limits-model-call';
import { LocalLLMProvider } from '../local-llm-provider';
import { tryFallbackAfterFailure } from '../local-llm-fallback';

const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
const sse = (delta: unknown, finish: string | null = null): string =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const ROLE = sse({ role: 'assistant', content: '' });
const TEXT = ['하나 ', '둘 ', '셋'].map((content) => sse({ content })).join('');

let answer: (res: ServerResponse) => unknown = () => undefined;
let requests = 0, closed = 0;
const server = createServer((req, res) => { req.resume(); requests += 1; res.on('close', () => { closed += 1; }); void answer(res); });
const open = (res: ServerResponse, first = ''): void => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); if (first) res.write(first); };
beforeAll(async () => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); });
afterAll(() => { server.closeAllConnections(); server.close(); });

const fastFail = process.env.LLM_FAST_FAIL_TIMEOUT_MS;
const DEFAULTS = { ...MODEL_CALL_LIMITS };
beforeEach(() => { Object.assign(MODEL_CALL_LIMITS, DEFAULTS); requests = 0; closed = 0; jest.clearAllMocks(); process.env.LLM_FAST_FAIL_TIMEOUT_MS = '5000'; });
afterEach(() => { if (fastFail === undefined) delete process.env.LLM_FAST_FAIL_TIMEOUT_MS; else process.env.LLM_FAST_FAIL_TIMEOUT_MS = fastFail; });

const ask = async (abortSignal?: AbortSignal) => {
    const client = new LLMClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', timeout: 10_000 });
    let text = '';
    const onToolCall = jest.fn();
    const startedAt = Date.now();
    const out = await new LocalLLMProvider(client)
        .streamChat({ messages: [{ role: 'user', content: 'q' }], modelId: 'm', thinking: false, ...(abortSignal && { abortSignal }) }, { onToken: (t) => { text += t; }, onToolCall })
        .then((result) => ({ result, error: undefined }), (error: Error & { code?: string }) => ({ result: undefined, error }));
    return { ...out, text, onToolCall, ms: Date.now() - startedAt };
};

/** 첫 조각들을 보낸 뒤 조각을 끝없이 보낸다 */
const endless = (first: string, more: (i: number) => string, perTick = 1) => (res: ServerResponse): void => {
    open(res, first);
    let i = 0;
    const timer = setInterval(() => { for (let k = 0; k < perTick; k++) res.write(more(i++)); }, 5);
    res.on('close', () => clearInterval(timer));
};
const toolArgs = (text: string, head = false): string =>
    sse({ tool_calls: [{ index: 0, ...(head && { id: 'c', type: 'function' }), function: { ...(head && { name: 't' }), arguments: text } }] });
const rows = (): string[] => metric.mock.calls.map(([row]) => (row as { finishReason: string }).finishReason);

describe.each([
    ['본문', ROLE, (i: number) => sse({ content: `글 ${i} ` }), /^글 0 글 1 /],
    ['추론', ROLE, (i: number) => sse({ reasoning_content: `생각 ${i} ` }), /^$/],
    ['본문에 섞인 추론', ROLE, (i: number) => sse({ content: i === 0 ? '<think>' : `생각 ${i} ` }), /^/],
    ['도구 인자', ROLE + TEXT + toolArgs('{"a":"', true), (i: number) => toolArgs(`글 ${i} `), /^하나 둘 셋$/],
    ['글로 새어 나온 도구 호출', ROLE + TEXT + sse({ content: '<tool_call>\n<function=t>' }), (i: number) => sse({ content: `글 ${i} ` }), /^하나 둘 셋$/],
] as const)('%s이 끝없이 오면', (_name, first, more, text) => {
    it.each([['길이', { MAX_OUTPUT_TOKENS: 30 }, undefined, 'length'], ['시간', { MAX_MS: 300 }, 'time_limit', 'time_limit']] as const)('%s에서 끝난다 — 오류 없이, 다시 부르지 않고, 도구 호출 없이', async (_by, limits, endedBy, row) => {
        Object.assign(MODEL_CALL_LIMITS, limits);
        answer = endless(first, more);
        const r = await ask();
        expect(r.error).toBeUndefined();
        expect(r.result).toMatchObject({ finishReason: 'length', usage: { finish_reason: 'length', ...(endedBy && { ended_by: endedBy }) } });
        expect(r.result?.usage.ended_by).toBe(endedBy);
        expect(r.text).toMatch(text);
        expect(r.result?.toolCalls).toBeUndefined();
        expect(r.onToolCall).not.toHaveBeenCalled();
        expect([requests, (tryFallbackAfterFailure as jest.Mock).mock.calls.length]).toEqual([1, 0]);
        await sleep(50);
        expect(closed).toBe(1);
        expect(rows()).toEqual([row]);
        if (_name.includes('추론')) expect(r.result?.content).toBe(''); // 쓰다 만 추론은 답이 아니다
        // 상류의 사용량이 없다 — 어림은 따로 적고 실측 자리에는 넣지 않는다
        expect(r.result?.usage.completion_tokens).toBeUndefined();
        expect(r.result?.usage.estimated_output_tokens).toBeGreaterThan(10);
        expect(metric.mock.calls.at(-1)?.[0]).toMatchObject({ completionTokens: r.result?.usage.estimated_output_tokens });
    });
});

it('글자 없는 조각만 이어져도 시간에서 끝난다', async () => {
    Object.assign(MODEL_CALL_LIMITS, { MAX_MS: 300, MAX_OUTPUT_TOKENS: 5 });
    answer = endless(ROLE, () => sse({}));
    const r = await ask();
    expect([r.error, r.result?.usage.ended_by, r.text]).toEqual([undefined, 'time_limit', '']);
});

it('같은 토막을 되풀이하면 끝낸다 — 도구 인자도', async () => {
    Object.assign(MODEL_CALL_LIMITS, { REPETITION_CHARS: 2000, REPETITION_MAX_PERIOD_CHARS: 500 });
    answer = endless(ROLE + TEXT + toolArgs('{"a":"', true), () => toolArgs('같은 줄을 또 씁니다. 아무리 써도 끝나지 않습니다. '), 5);
    const r = await ask();
    expect([r.error, r.result?.usage.ended_by, r.text]).toEqual([undefined, 'repetition', '하나 둘 셋']);
    expect(rows()).toEqual(['repetition']);
});

it('상한에 닿지 않은 답은 그대로다', async () => {
    MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS = 4; // 어림으로 세 토큰쯤이다
    answer = (res) => { open(res, `${ROLE}${TEXT}${sse({}, 'stop')}`); res.end('data: [DONE]\n\n'); };
    expect((await ask()).result).toMatchObject({ content: '하나 둘 셋', finishReason: 'stop' });
});

it('상류가 길이로 끝낸 답의 깨진 도구 호출은 깨졌다고 알린다', async () => {
    answer = (res) => { open(res, `${ROLE}${toolArgs('{"a":"쓰다 만', true)}${sse({}, 'length')}`); res.end('data: [DONE]\n\n'); };
    expect((await ask()).result?.toolCalls).toMatchObject([{ name: 't', argumentsInvalid: true }]);
});

it('먼저 조용해지면 무응답으로 끝난다', async () => {
    MODEL_CALL_LIMITS.MAX_MS = 2000;
    answer = (res) => open(res, ROLE + TEXT);
    expect((await ask()).error).toMatchObject({ code: 'UPSTREAM_TIMEOUT' });
});

it('아무것도 받지 못한 채 시간이 다 되면 무응답이다', async () => {
    MODEL_CALL_LIMITS.MAX_MS = 200;
    answer = () => undefined;
    expect((await ask()).error).toMatchObject({ code: 'UPSTREAM_TIMEOUT' });
});

it('사용자가 먼저 중지하면 중지로 끝난다', async () => {
    MODEL_CALL_LIMITS.MAX_MS = 300;
    answer = endless(ROLE, (i) => sse({ content: `글 ${i} ` }));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const r = await ask(stop.signal);
    expect(r.ms).toBeLessThan(290);
    expect(r.result?.usage.ended_by).toBeUndefined();
});

it('0 이면 끈다', async () => {
    Object.assign(MODEL_CALL_LIMITS, { MAX_MS: 0, MAX_OUTPUT_TOKENS: 0, REPETITION_CHARS: 0 });
    answer = endless(ROLE, () => sse({ content: '같은 글 ' }), 5);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 600);
    const r = await ask(stop.signal);
    expect(r.ms).toBeGreaterThanOrEqual(590);
});
