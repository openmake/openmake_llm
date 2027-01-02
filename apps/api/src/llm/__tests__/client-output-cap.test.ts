/** 모델에 실제로 보내는 요청의 출력 상한과, 상한으로 끝낸 호출의 사용량 — 실제 HTTP 상류로 본다 */
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

const settled = jest.fn();
const cost = jest.fn();
const metric = jest.fn();
let context: number | undefined;
jest.mock('../user-quota', () => ({ reserveUserQuota: async () => ({ id: 1 }), settleUserQuota: async (_r: unknown, tokens: number) => { settled(tokens); } }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: (row: unknown) => metric(row), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async (row: unknown) => { cost(row); return 0; }) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));
jest.mock('../../config/model-pool', () => ({ ...jest.requireActual('../../config/model-pool'), knownContext: () => context }));

import { MODEL_CALL_LIMITS } from '../../config/runtime-limits-model-call';
import { LLMClient } from '../client';
import type { ModelOptions, ToolDefinition } from '../types';

const DEFAULTS = { ...MODEL_CALL_LIMITS };
const sse = (delta: unknown, finish: string | null = null): string =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
let body: { max_tokens?: number; stream?: boolean } = {};
let answer: (res: ServerResponse) => void = () => undefined;
const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d: Buffer) => { raw += d.toString(); });
    req.on('end', () => {
        body = JSON.parse(raw) as typeof body;
        if (body.stream) { res.writeHead(200, { 'content-type': 'text/event-stream' }); answer(res); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }));
    });
});
beforeAll(async () => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); });
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { Object.assign(MODEL_CALL_LIMITS, DEFAULTS); context = 200_000; jest.clearAllMocks(); answer = (res) => { res.end(`${sse({ content: 'ok' })}${sse({}, 'stop')}data: [DONE]\n\n`); }; });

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

    it('도구 정의도 입력으로 보고 남은 자리를 센다', async () => {
        context = 60_000;
        await ask(undefined, stream);
        const plain = body.max_tokens ?? 0;
        await ask(undefined, stream, 'q', [{ type: 'function', function: { name: 't', description: 'word '.repeat(12_000), parameters: { type: 'object', properties: {} } } }]);
        expect(plain).toBe(40_000);
        expect(body.max_tokens).toBeLessThan(plain);
    });
});

it('상한으로 끝낸 호출의 어림은 수치 행에만 적는다 — 한도 정산과 비용 원장에는 넣지 않는다', async () => {
    MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS = 30;
    answer = (res) => {
        let i = 0;
        const timer = setInterval(() => { res.write(sse({ content: `글 ${i++} ` })); }, 2);
        res.on('close', () => clearInterval(timer));
    };
    const out = await ask(undefined, true);
    expect(out.metrics?.estimated_output_tokens).toBeGreaterThan(10);
    await new Promise((r) => setTimeout(r, 20));
    expect(metric).toHaveBeenCalledTimes(1);
    expect(metric.mock.calls[0][0]).toMatchObject({ completionTokens: out.metrics?.estimated_output_tokens, finishReason: 'length' });
    expect(settled.mock.calls).toEqual([[0]]);
    expect(cost.mock.calls.filter(([row]) => (row as { completionTokens: number }).completionTokens > 0)).toEqual([]);
});
