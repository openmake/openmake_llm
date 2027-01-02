/**
 * 흘려 받는 호출이 받은 양의 기록 — 실제 HTTP 상류로. 화면에 나가지 않는 것도 종류별로 세고, 끊긴 호출의 수치 행에 어림한 토큰이 남는다.
 */
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

const metric = jest.fn();
const lines: Array<[string, string]> = [];
const keep = (level: string) => (message: string): void => { if (/chunks=/.test(message)) lines.push([level, message]); };
jest.mock('../../utils/logger', () => ({ createLogger: () => ({ debug: keep('debug'), info: keep('info'), warn: jest.fn(), error: jest.fn() }) }));
jest.mock('../user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: async () => undefined }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: (m: unknown) => metric(m), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));

import { LLMClient } from '../client';
import { estimateTokens } from '../model-pool';
import { LLM_TIMEOUTS } from '../../config/timeouts';

const sse = (delta: unknown, finish: string | null = null, usage?: unknown): string =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
const args = (text: string, head = false): string =>
    sse({ tool_calls: [{ index: 0, ...(head && { id: 'c', type: 'function' }), function: { ...(head && { name: 'write' }), arguments: text } }] });

let answer: (res: ServerResponse) => unknown = () => undefined;
const server = createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'text/event-stream' }); void answer(res); });
beforeAll(async () => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); });
afterAll(() => { server.closeAllConnections(); server.close(); });
const timing = LLM_TIMEOUTS as { STREAM_REPORT_INTERVAL_MS: number };
const interval = timing.STREAM_REPORT_INTERVAL_MS;
beforeEach(() => { metric.mockClear(); lines.length = 0; timing.STREAM_REPORT_INTERVAL_MS = interval; });

const call = (signal?: AbortSignal, stall?: { idleMs: number }) =>
    new LLMClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', timeout: 10_000 })
        .chat([{ role: 'user', content: 'q' }], undefined, () => undefined, { requestClass: 'interactive', ...(signal && { signal }), ...(stall && { stall }) })
        .then(() => 'ok', (e: Error & { code?: string }) => e.code ?? e.message);
/** 조각들을 보내고 연 채로 둔 뒤 사용자가 중지한다 */
async function stopAfter(chunks: string): Promise<void> {
    const stop = new AbortController();
    answer = (res) => { res.write(chunks); setTimeout(() => stop.abort(), 80); };
    await call(stop.signal);
}

it('중지한 호출 — 추론·본문·도구 인자를 따로 세고, 수치 행에 받은 만큼의 토큰 어림이 남는다', async () => {
    await stopAfter(sse({ role: 'assistant', content: '' }) + sse({ reasoning_content: '생각해 보자' }) + sse({ content: '파일을 쓸게요' }) + args('{"a":"', true) + args('가나다라'));
    expect(lines).toHaveLength(1);
    expect(lines[0][0]).toBe('info');
    expect(lines[0][1]).toMatch(/^cut model=m class=interactive ms=\d+ chunks=5 tokens~\d+ chars: thinking=6 text=7 tool_args=15 held=0 empty_chunks=1$/);
    expect(metric).toHaveBeenCalledTimes(1);
    expect(metric.mock.calls[0][0]).toMatchObject({ finishReason: 'aborted', completionTokens: estimateTokens('생각해 보자파일을 쓸게요write{"a":"가나다라') });
});

it('글로 새어 나온 도구 호출은 본문과 따로 센다 — 내용은 기록하지 않는다', async () => {
    await stopAfter(sse({ reasoning_content: '음' }) + sse({ content: '<tool_call>' }) + sse({ content: '<function=write>' }) + sse({ content: '비밀 글' }));
    expect(lines[0][1]).toContain('text=11 tool_args=0 held=20 ');
    expect(lines[0][1]).not.toContain('비밀');
});

it('조용해져 끊긴 호출도 받은 양을 남긴다', async () => {
    answer = (res) => { res.write(sse({ content: '하나 둘' })); };
    expect(await call(undefined, { idleMs: 100 })).toBe('UPSTREAM_TIMEOUT');
    expect(lines.map(([, l]) => l.split(' ')[0])).toEqual(['cut']);
    expect(metric.mock.calls[0][0]).toMatchObject({ finishReason: 'aborted', completionTokens: estimateTokens('하나 둘') });
});

it('긴 글도 조각마다 올림이 쌓이지 않게 어림한다', async () => {
    await stopAfter(Array.from({ length: 1500 }, () => sse({ content: 'abcd' })).join(''));
    const { completionTokens } = metric.mock.calls[0][0] as { completionTokens: number };
    expect(Math.abs(completionTokens - estimateTokens('abcd'.repeat(1500)))).toBeLessThanOrEqual(5);
});

it('짧게 끝난 호출은 상류의 사용량을 그대로 쓰고 debug 로만 남긴다', async () => {
    answer = (res) => res.end(`${sse({ content: '답' })}${sse({}, 'stop', { prompt_tokens: 3, completion_tokens: 9 })}data: [DONE]\n\n`);
    expect(await call()).toBe('ok');
    expect(lines.map(([level, l]) => [level, l.split(' ')[0]])).toEqual([['debug', 'complete']]);
    expect(metric.mock.calls[0][0]).toMatchObject({ completionTokens: 9, finishReason: 'stop' });
});

it('오래 이어지는 호출은 받는 동안에도 간격마다 남긴다', async () => {
    timing.STREAM_REPORT_INTERVAL_MS = 60;
    answer = async (res) => {
        for (let i = 0; i < 10; i++) { res.write(args('가', i === 0)); await new Promise((r) => { setTimeout(r, 20); }); }
        res.end(`${sse({}, 'tool_calls')}data: [DONE]\n\n`);
    };
    expect(await call()).toBe('ok');
    const states = lines.map(([level, l]) => `${level} ${l.split(' ')[0]}`);
    expect(states.at(-1)).toBe('info complete');
    const during = states.slice(0, -1);
    expect(new Set(during)).toEqual(new Set(['info receiving']));
    expect(during.length).toBeGreaterThanOrEqual(2);
    expect(during.length).toBeLessThanOrEqual(5);
});
