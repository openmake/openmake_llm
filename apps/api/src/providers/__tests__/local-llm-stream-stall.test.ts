/**
 * 내부 모델 채팅의 무응답 감시 — 실제 HTTP 상류가 조용해지면 시한에 끝나고, 조각이 오는 동안은 오래 걸려도 끊지 않는다.
 */
process.env.LLM_STREAM_FIRST_CHUNK_TIMEOUT_MS = '400';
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
import { defaultStallLimits } from '../../llm/stream-stall';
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
beforeEach(() => { requests = 0; closed = 0; jest.clearAllMocks(); process.env.LLM_FAST_FAIL_TIMEOUT_MS = '5000'; });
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

describe('조용해지면 끝낸다', () => {
    it.each([
        ['첫 조각 뒤', ROLE, ''],
        ['글을 쓰다가', ROLE + TEXT, '하나 둘 셋'],
        ['도구 인자를 쓰다가', ROLE + TEXT + sse({ tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: 't', arguments: '{"a":' } }] }), '하나 둘 셋'],
    ])('%s 조용해지면 UPSTREAM_TIMEOUT 으로 끝난다 — 받은 글은 내보내고, 다시 부르지 않는다', async (_name, sent, text) => {
        answer = (res) => open(res, sent);
        const r = await ask();
        expect(r.error).toMatchObject({ code: 'UPSTREAM_TIMEOUT', message: expect.stringContaining('idle, 300ms') });
        expect(r.ms).toBeLessThan(3000);
        expect(r.text).toBe(text);
        expect(r.onToolCall).not.toHaveBeenCalled();
        expect([requests, (tryFallbackAfterFailure as jest.Mock).mock.calls.length]).toEqual([1, 0]);
        // 상류 요청도 끊는다
        await sleep(50);
        expect(closed).toBe(1);
        // 끊긴 호출로 한 줄 남고, 예약한 사용량은 돌려준다
        expect(metric.mock.calls.map(([row]) => (row as { finishReason: string }).finishReason)).toEqual(['aborted']);
        expect(settle).toHaveBeenCalledWith(null, 0);
    });

    it('다른 모델로 다시 부른 시도도 첫 조각이 없으면 끝난다', async () => {
        process.env.LLM_FAST_FAIL_TIMEOUT_MS = '200';
        answer = (res) => open(res);
        const r = await ask();
        expect(r.error).toMatchObject({ code: 'UPSTREAM_TIMEOUT', message: expect.stringContaining('first_chunk') });
        expect([requests, (tryFallbackAfterFailure as jest.Mock).mock.calls.length]).toEqual([2, 1]);
    });

    it('fast-fail 을 꺼도 첫 조각을 끝없이 기다리지 않는다', async () => {
        process.env.LLM_FAST_FAIL_TIMEOUT_MS = '0';
        answer = () => undefined;
        const r = await ask();
        expect(r.error).toMatchObject({ code: 'UPSTREAM_TIMEOUT' });
        expect(requests).toBe(1);
    });
});

describe('끊지 않는다', () => {
    it.each([
        ['오래 생각해도', () => sse({ reasoning_content: '음' }), 'stop'],
        ['내용 없는 조각만 와도', () => sse({}), 'stop'],
        ['도구 인자를 길게 써도', (i: number) => sse({ tool_calls: [{ index: 0, ...(i === 0 && { id: 'c', type: 'function' }), function: { ...(i === 0 && { name: 't' }), arguments: i === 0 ? '{' : i === 4 ? '}' : ' ' } }] }), 'tool_calls'],
    ])('%s 조각이 오는 한 — 전체는 시한보다 길다', async (_name, piece, finishReason) => {
        answer = async (res) => {
            open(res, ROLE);
            for (let i = 0; i < 5; i++) { await sleep(150); res.write(piece(i)); }
            res.end(`${TEXT}${sse({}, 'stop')}data: [DONE]\n\n`);
        };
        const r = await ask();
        expect(r.error).toBeUndefined();
        expect(r.ms).toBeGreaterThan(700);
        expect(r.result?.finishReason).toBe(finishReason);
    });

    it('끝 이유까지 보낸 뒤 연결만 붙잡고 있으면 다 받은 답이다', async () => {
        answer = (res) => open(res, `${ROLE}${TEXT}${sse({}, 'stop')}`);
        const r = await ask();
        expect(r.result).toMatchObject({ content: '하나 둘 셋', finishReason: 'stop' });
    });

    it('사용자가 멈춘 것은 무응답으로 적지 않는다', async () => {
        answer = (res) => open(res, ROLE + TEXT);
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 100);
        const r = await ask(stop.signal);
        expect(r.error?.code).not.toBe('UPSTREAM_TIMEOUT');
        expect(r.ms).toBeLessThan(290);
    });
});

describe('켜고 끄는 것과 시한', () => {
    const quiet = async (stall?: { firstChunkMs?: number; idleMs?: number }): Promise<string> => {
        answer = (res) => open(res, ROLE);
        const client = new LLMClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm' });
        const stop = new AbortController();
        const call = client.chat([{ role: 'user', content: 'q' }], undefined, () => undefined, { signal: stop.signal, ...(stall && { stall }) })
            .then(() => '끝남', (e: Error & { code?: string }) => String(e.code));
        const out = await Promise.race([call, sleep(600).then(() => '기다리는 중')]);
        stop.abort();
        await call;
        return out;
    };

    it('청한 호출만 감시하고, 0 이면 끈다', async () => {
        expect(await quiet({})).toBe('UPSTREAM_TIMEOUT');
        expect(await quiet()).toBe('기다리는 중');
        expect(await quiet({ idleMs: 0 })).toBe('기다리는 중');
    });

    it('내부 모델의 첫 조각 시한은 입력 크기만큼 늘고, 외부 모델은 외부 시한을 쓴다', () => {
        expect(defaultStallLimits({ external: false, inputTokens: 0 })).toEqual({ firstChunkMs: 400, idleMs: 300 });
        expect(defaultStallLimits({ external: false, inputTokens: 50_000 })).toEqual({ firstChunkMs: 50_400, idleMs: 300 });
        expect(defaultStallLimits({ external: true, inputTokens: 50_000 })).toEqual({ firstChunkMs: 120_000, idleMs: 120_000 });
    });
});
