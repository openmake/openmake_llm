/** 예약한 사용량의 정산 — 모델의 답을 기다린 뒤 한 번, 쓴 만큼으로 한다 */
const released = jest.fn();
const settle = jest.fn(async (..._a: unknown[]) => released);
const ledger = jest.fn();
const nonStreamChat = jest.fn();
const metric = jest.fn();
const RESERVATION = { id: 'r', at: Date.UTC(2026, 11, 9, 23, 59, 59) };
jest.mock('../user-quota', () => ({ reserveUserQuota: async () => RESERVATION, settleUserQuota: (...a: unknown[]) => settle(...a) }));
jest.mock('../stream-parser', () => ({ nonStreamChat: (...a: unknown[]) => nonStreamChat(...a), streamChat: (...a: unknown[]) => nonStreamChat(...a) }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: (...a: unknown[]) => metric(...a), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: (...a: unknown[]) => ledger(...a) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));

import { LLMClient } from '../client';

const ANSWER = { role: 'assistant', content: 'ok', metrics: { prompt_tokens: 30, completion_tokens: 4, finish_reason: 'stop' } };
const client = () => new LLMClient({ model: 'm', userId: '11' });
const ask = (onToken?: () => void) => client().chat([{ role: 'user', content: '안녕' }], undefined, onToken);

beforeEach(() => { settle.mockClear(); ledger.mockClear(); metric.mockClear(); nonStreamChat.mockReset(); });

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
        expect(settle.mock.calls).toEqual([[RESERVATION, 34]]);
        expect(ledger.mock.calls).toEqual([[expect.objectContaining({ model: 'm', promptTokens: 30, completionTokens: 4, occurredAt: new Date(RESERVATION.at), onStored: released })]]);
        expect(ledger.mock.invocationCallOrder[0]).toBeGreaterThan(settle.mock.invocationCallOrder[0]);
    });

    it('버킷을 정산하기 전에는 원장에 적지 않고, 답은 그것을 기다리지 않는다', async () => {
        let settled: (value: typeof released) => void = () => undefined;
        settle.mockImplementationOnce(() => new Promise((resolve) => { settled = resolve; }));
        nonStreamChat.mockResolvedValue(ANSWER);
        await expect(ask()).resolves.toMatchObject({ content: 'ok' });
        expect(settle).toHaveBeenCalledTimes(1);
        expect(ledger).not.toHaveBeenCalled();
        settled(released);
        await new Promise((resolve) => setImmediate(resolve));
        expect(ledger).toHaveBeenCalledTimes(1);
    });

    it.each([['실패', new Error('상류 오류')], ['중단', Object.assign(new Error('aborted'), { name: 'AbortError' })]])('상류에서 %s하면 예약을 돌려주고, 보내기 전의 실패로 적지 않는다', async (_name, error) => {
        nonStreamChat.mockRejectedValue(error);
        await expect(ask()).rejects.toThrow();
        expect(settle.mock.calls).toEqual([[RESERVATION, 0]]);
        expect(ledger).not.toHaveBeenCalled();
        expect(metric.mock.calls.filter(([row]) => (row as { errorCode?: string }).errorCode)).toEqual([]);
    });

    it('보내기 전에 실패해도 예약을 돌려주고 한 줄 남긴다', async () => {
        const broken = { get think(): never { throw new Error('준비 실패'); } };
        await expect(client().chat([{ role: 'user', content: '안녕' }], undefined, undefined, broken)).rejects.toThrow('준비 실패');
        expect(nonStreamChat).not.toHaveBeenCalled();
        expect(settle.mock.calls).toEqual([[RESERVATION, 0]]);
        expect(metric.mock.calls).toEqual([[expect.objectContaining({ errorCode: 'unknown' })]]);
    });
});
