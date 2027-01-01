/** 예약한 사용량의 정산 — 모델의 답을 기다린 뒤 한 번, 쓴 만큼으로 한다 */
const settle = jest.fn(async (..._a: unknown[]) => undefined);
const nonStreamChat = jest.fn();
const metric = jest.fn();
const RESERVATION = { id: 'r' };
jest.mock('../user-quota', () => ({ reserveUserQuota: async () => RESERVATION, settleUserQuota: (...a: unknown[]) => settle(...a) }));
jest.mock('../stream-parser', () => ({ nonStreamChat: (...a: unknown[]) => nonStreamChat(...a), streamChat: (...a: unknown[]) => nonStreamChat(...a) }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: (...a: unknown[]) => metric(...a), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));

import { LLMClient } from '../client';

const ANSWER = { role: 'assistant', content: 'ok', metrics: { prompt_tokens: 30, completion_tokens: 4, finish_reason: 'stop' } };
const client = () => new LLMClient({ model: 'm', userId: '11' });
const ask = (onToken?: () => void) => client().chat([{ role: 'user', content: '안녕' }], undefined, onToken);

beforeEach(() => { settle.mockClear(); metric.mockClear(); nonStreamChat.mockReset(); });

describe('LLMClient 사용량 정산', () => {
    it.each([['한 번에', undefined], ['스트리밍', () => undefined]])('%s: 답이 오기 전에는 예약을 쥐고, 온 뒤 쓴 만큼으로 한 번 맞춘다', async (_name, onToken) => {
        let answer: (value: unknown) => void = () => undefined;
        const asked = new Promise<void>((seen) => nonStreamChat.mockImplementation(() => { seen(); return new Promise((resolve) => { answer = resolve; }); }));
        const done = ask(onToken);
        await asked;
        await new Promise((resolve) => setImmediate(resolve));
        expect(settle).not.toHaveBeenCalled();
        answer(ANSWER);
        await expect(done).resolves.toMatchObject({ content: 'ok' });
        expect(settle.mock.calls).toEqual([[RESERVATION, 34, expect.any(Promise)]]);
    });

    it.each([['실패', new Error('상류 오류')], ['중단', Object.assign(new Error('aborted'), { name: 'AbortError' })]])('%s하면 예약을 돌려주고 호출의 기록을 남긴다', async (_name, error) => {
        nonStreamChat.mockRejectedValue(error);
        await expect(ask()).rejects.toThrow();
        expect(settle.mock.calls).toEqual([[RESERVATION, 0, undefined]]);
        expect(metric).toHaveBeenCalledTimes(1);
    });
});
