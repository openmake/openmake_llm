/** 모델에 실제로 보내는 요청의 출력 상한과, 상한으로 끝낸 호출의 사용량 — 실제 HTTP 상류로 본다 */
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

const settled = jest.fn();
const cost = jest.fn();
const metric = jest.fn();
let context: number | undefined;
const tallied = { note: jest.fn(), end: jest.fn() };
jest.mock('../stream-tally', () => {
    const actual = jest.requireActual('../stream-tally') as typeof import('../stream-tally');
    return { ...actual, createStreamTally: (p: { model: string }) => {
        const tally = actual.createStreamTally(p);
        return { ...tally, note: (...a: Parameters<typeof tally.note>) => { tallied.note(...a); tally.note(...a); }, end: (how: 'cut') => { tallied.end(how); tally.end(how); } };
    } };
});
jest.mock('../user-quota', () => ({ reserveUserQuota: async () => ({ id: 1 }), settleUserQuota: async (_r: unknown, tokens: number) => { settled(tokens); } }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: (row: unknown) => metric(row), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async (row: unknown) => { cost(row); return 0; }) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));
jest.mock('../../config/model-pool', () => ({ ...jest.requireActual('../../config/model-pool'), knownContext: () => context }));

import { MODEL_CALL_LIMITS } from '../../config/runtime-limits-model-call';
import { LLMClient } from '../client';
import { estimateMessageTokens, estimateTokens } from '../model-pool';
import type { ModelOptions, ToolDefinition } from '../types';

const DEFAULTS = { ...MODEL_CALL_LIMITS };
const sse = (delta: unknown, finish: string | null = null): string =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
let body: { max_tokens?: number; stream?: boolean } = {};
let answer: (res: ServerResponse) => void = () => undefined;
let refused = false;
const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d: Buffer) => { raw += d.toString(); });
    req.on('end', () => {
        body = JSON.parse(raw) as typeof body;
        if (refused) { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":{"message":"no"}}'); return; }
        if (body.stream) { res.writeHead(200, { 'content-type': 'text/event-stream' }); answer(res); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }));
    });
});
beforeAll(async () => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); });
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { Object.assign(MODEL_CALL_LIMITS, DEFAULTS); context = 200_000; refused = false; jest.clearAllMocks(); answer = (res) => { res.end(`${sse({ content: 'ok' })}${sse({}, 'stop')}data: [DONE]\n\n`); }; });

const ask = (options: ModelOptions | undefined, stream: boolean, text = 'q', tools?: ToolDefinition[]) =>
    new LLMClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', timeout: 10_000 })
        .chat([{ role: 'user', content: text }], options, stream ? () => undefined : undefined, tools && { tools });

describe.each([['흘려 받는', true], ['한 번에 받는', false]])('%s 요청', (_name, stream) => {
    it.each<[string, ModelOptions | undefined, number | undefined, number | undefined]>([
        ['적지 않으면 상한', undefined, 200_000, 40_000],
        ['더 큰 값은 상한까지', { num_predict: 90_000 }, 200_000, 40_000],
        ['더 작은 값은 그대로', { num_predict: 300 }, 200_000, 300],
        ['문맥을 모르면 싣지 않는다', undefined, undefined, undefined],
    ])('%s', async (_what, options, known, expected) => {
        context = known;
        await ask(options, stream);
        expect([body.stream ?? false, body.max_tokens]).toEqual([stream, expected]);
    });

    it('부른 쪽의 작은 값은 남은 자리까지만 줄고, 입력만으로 문맥이 찼으면 그대로 간다', async () => {
        context = 32_768;
        const room = (text: string): number => 32_768 - 1024 - estimateMessageTokens([{ role: 'user', content: text }]) - estimateTokens('[[],[]]');
        const text = 'word'.repeat(Math.floor((room('') - 1_744) / 1.05)); // 'word' 하나가 어림으로 1.05 토큰 — 한 번에 길이를 맞춘다
        expect(room(text)).toBeGreaterThan(1_700);
        expect(room(text)).toBeLessThan(1_800);
        await ask({ num_predict: 2_000 }, stream, text);
        expect(body.max_tokens).toBe(room(text));
        await ask({ num_predict: 2_000 }, stream, text + 'word '.repeat(5_000));
        expect(body.max_tokens).toBe(2_000);
    });

    it('도구 정의도 입력으로 보고 남은 자리를 센다', async () => {
        context = 60_000;
        await ask(undefined, stream);
        const plain = body.max_tokens ?? 0;
        await ask(undefined, stream, 'q', [{ type: 'function', function: { name: 't', description: 'word '.repeat(12_000), parameters: { type: 'object', properties: {} } } }]);
        expect(plain).toBe(40_000);
        expect(body.max_tokens).toBeLessThan(plain);
    });
});

/** 끊을 때까지 계속 흘리는 상류 */
const endless = (res: ServerResponse): void => {
    let i = 0;
    const timer = setInterval(() => { res.write(Array.from({ length: 10 }, () => sse({ content: `글 ${i++} ` })).join('')); }, 2);
    res.on('close', () => clearInterval(timer));
};
const until = async (done: () => boolean): Promise<void> => { while (!done()) await new Promise((r) => setTimeout(r, 2)); };

it('상한으로 끝낸 호출의 어림은 수치 행에만 적는다 — 한도 정산과 비용 원장에는 넣지 않는다', async () => {
    MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS = 30;
    answer = endless;
    const out = await ask(undefined, true);
    expect(out.metrics?.estimated_output_tokens).toBeGreaterThan(10);
    await until(() => metric.mock.calls.length > 0 && settled.mock.calls.length > 0);
    expect(metric).toHaveBeenCalledTimes(1);
    expect(metric.mock.calls[0][0]).toMatchObject({ completionTokens: out.metrics?.estimated_output_tokens, finishReason: 'length' });
    expect(settled.mock.calls).toEqual([[0]]);
    expect(cost.mock.calls.filter(([row]) => (row as { completionTokens: number }).completionTokens > 0)).toEqual([]);
});

describe('받은 양의 기록은 어떻게 끝나도 한 번만 맺는다', () => {
    const chat = (extra: Record<string, unknown> = {}) => new LLMClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', timeout: 10_000 })
        .chat([{ role: 'user', content: 'q' }], undefined, () => undefined, extra).then((r) => r.metrics?.finish_reason ?? (r.aborted ? 'aborted' : 'stop'), (e: { code?: string }) => e.code);

    it('길이 상한 — 조각마다 세고, 상한에서 끝난 답이다', async () => {
        MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS = 30;
        answer = endless;
        expect(await chat()).toBe('length');
        expect(tallied.end.mock.calls).toEqual([['cut']]);
        expect(tallied.note.mock.calls.length).toBeGreaterThan(20);
        expect(metric).toHaveBeenCalledTimes(1);
    });

    it('정상으로 끝난 답', async () => {
        expect(await chat()).toBe('stop');
        expect(tallied.end.mock.calls).toEqual([['complete']]);
    });

    it('아무것도 오지 않아 시간 상한에 닿은 호출', async () => {
        MODEL_CALL_LIMITS.MAX_MS = 100;
        answer = () => undefined;
        expect(await chat()).toBe('UPSTREAM_TIMEOUT');
        expect(tallied.end.mock.calls).toEqual([['cut']]);
        expect(metric).toHaveBeenCalledTimes(1);
    });

    it('사용자가 중지한 호출 — 받은 만큼의 어림이 수치 행에 남는다', async () => {
        answer = endless;
        const stop = new AbortController();
        void until(() => tallied.note.mock.calls.length > 20).then(() => stop.abort());
        expect(await chat({ signal: stop.signal })).toBe('aborted');
        expect(tallied.end.mock.calls).toEqual([['cut']]);
        expect(metric.mock.calls.map(([row]) => [(row as { finishReason: string }).finishReason, (row as { completionTokens: number }).completionTokens > 3])).toEqual([['aborted', true]]);
    });

    it('조용해진 호출 — 무응답 감시가 끊는다', async () => {
        answer = (res) => { res.write(sse({ content: '앞부분' })); };
        expect(await chat({ stall: { firstChunkMs: 100, idleMs: 100 } })).toBe('UPSTREAM_TIMEOUT');
        expect(tallied.end.mock.calls).toEqual([['cut']]);
    });

    it('상류가 거절한 호출은 실패로 한 번 맺는다', async () => {
        refused = true;
        expect(await chat()).not.toBe('stop');
        expect(tallied.end.mock.calls).toEqual([['failed']]);
    });

    it('붙들어 둔 글의 조각에서도 무응답 감시를 새로 재고, 받은 양을 적고, 상한을 센다', async () => {
        MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS = 200;
        answer = (res) => {
            res.write(sse({ reasoning_content: '음' }) + sse({ content: '<tool_call>' }) + sse({ content: '<function=write>' }));
            const timer = setInterval(() => { res.write(sse({ content: '붙들어 둔 글 '.repeat(20) })); }, 30);
            res.on('close', () => clearInterval(timer));
        };
        const startedAt = Date.now();
        expect(await chat({ stall: { firstChunkMs: 200, idleMs: 200 } })).toBe('length'); // 세지 않으면 끝나지 않고, 새로 재지 않으면 200ms 에 무응답이다
        expect(Date.now() - startedAt).toBeGreaterThan(300);
        expect(tallied.note.mock.calls.filter(([, held]) => held === true).length).toBeGreaterThan(5);
        expect(tallied.end.mock.calls).toEqual([['cut']]);
    });
});
