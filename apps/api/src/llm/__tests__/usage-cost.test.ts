/**
 * 공급자 확정 비용(usage.cost, USD) 해석 — 채팅(openai-compat-provider)과 역할(stream-parser) 경로가 같은 함수(readUsageCostMicros)를 쓴다.
 * 종전: 역할 경로 스트림 파서는 usage.cost 를 버렸고, 채팅 경로는 음수·NaN 도 그대로 넘겼다(2026-12-13 보고서 4절 D).
 */
import OpenAI from 'openai';
import { readUsageCostMicros } from '../usage-cost';
import { streamChat, nonStreamChat } from '../stream-parser';
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from '../../__tests__/utils/llm-fixture-server';

describe('readUsageCostMicros', () => {
    test.each([
        [{ cost: 0.0123 }, 12_300],
        [{ cost: 0 }, 0],
        [{ cost: 0.0000004 }, 0],
        [{ cost: 0.0000005 }, 1],
        [{ cost: 1.5, prompt_tokens: 3 }, 1_500_000],
    ])('%p → %p micros', (usage, micros) => {
        expect(readUsageCostMicros(usage)).toBe(micros);
    });
    test.each([[undefined], [null], ['0.1'], [{}], [{ cost: '0.1' }], [{ cost: -0.01 }], [{ cost: Number.NaN }], [{ cost: Number.POSITIVE_INFINITY }]])(
        '쓸 수 없는 값 %p 는 undefined — 비용을 꾸미지 않는다', (usage) => {
            expect(readUsageCostMicros(usage)).toBeUndefined();
        });
});

describe('stream-parser — usage.cost 를 metrics.cost_usd_micros 로', () => {
    let fixture: LlmFixture;
    let reply: (index: number) => FixtureReply;
    const client = () => new OpenAI({ baseURL: fixture.baseURL, apiKey: 'test', maxRetries: 0 });
    const request = { model: 'fixture', messages: [{ role: 'user' as const, content: '안녕' }] };
    const NO_THINK = { chat_template_kwargs: { enable_thinking: false } };
    beforeAll(async () => { fixture = await startLlmFixture((i) => reply(i)); });
    afterAll(async () => { await fixture.close(); });

    test('스트림: 마지막 usage 청크의 cost 를 싣는다', async () => {
        reply = () => ({ kind: 'stream', chunks: [
            sseChunk({ content: '안' }),
            sseChunk({ content: '녕' }, { finish_reason: 'stop', usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.000321 } }),
        ] });
        const r = await streamChat(client(), request, () => undefined, NO_THINK);
        expect(r.metrics).toMatchObject({ prompt_tokens: 10, completion_tokens: 2, cost_usd_micros: 321 });
    });
    test('스트림: cost 가 없거나 쓸 수 없으면 키가 없다', async () => {
        reply = () => ({ kind: 'stream', chunks: [
            sseChunk({ content: 'x' }, { finish_reason: 'stop', usage: { prompt_tokens: 10, completion_tokens: 2, cost: -1 } }),
        ] });
        const r = await streamChat(client(), request, () => undefined, NO_THINK);
        expect(r.metrics).not.toHaveProperty('cost_usd_micros');
    });
    test('비스트림: usage.cost 를 싣고, 없으면 키가 없다', async () => {
        reply = () => ({ kind: 'json', body: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 4, completion_tokens: 1, cost: 0.002 } } });
        expect((await nonStreamChat(client(), request, NO_THINK)).metrics).toMatchObject({ cost_usd_micros: 2000 });
        reply = () => ({ kind: 'json', body: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 4, completion_tokens: 1 } } });
        expect((await nonStreamChat(client(), request, NO_THINK)).metrics).not.toHaveProperty('cost_usd_micros');
    });
});
