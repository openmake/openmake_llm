/** 다 오기 전에 끊긴 호출은 수치 표에 그렇게 남는다 */
const streamChat = jest.fn();
const nonStreamChat = jest.fn();
const metric = jest.fn();
jest.mock('../user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: async () => undefined }));
jest.mock('../stream-parser', () => ({ streamChat: (...a: unknown[]) => streamChat(...a), nonStreamChat: (...a: unknown[]) => nonStreamChat(...a) }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: (...a: unknown[]) => metric(...a), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));

import { APIConnectionError, APIError, APIUserAbortError } from 'openai';
import { LLMClient } from '../client';

const recorded = async (answer: Record<string, unknown>) => {
    metric.mockClear();
    streamChat.mockResolvedValue({ role: 'assistant', content: '', ...answer });
    await new LLMClient({ model: 'm' }).chat([{ role: 'user', content: '안녕' }], undefined, () => undefined);
    expect(metric).toHaveBeenCalledTimes(1);
    return metric.mock.calls[0][0] as { finishReason: string | null; errorCode?: string };
};

describe('LLMClient 수치 — 끝난 까닭', () => {
    it.each([
        ['끝 이유가 오기 전에 끊김', { aborted: true }, 'aborted'],
        ['도구 호출로 끝났지만 중단되어 호출을 버림', { aborted: true, metrics: { finish_reason: 'tool_calls' } }, 'aborted'],
        ['답을 다 받은 뒤 중단', { aborted: true, metrics: { finish_reason: 'stop' } }, 'stop'],
        ['정상 종료', { metrics: { finish_reason: 'stop' } }, 'stop'],
        ['끝 이유를 알려 주지 않은 모델', {}, null],
    ])('%s', async (_name, answer, expected) => {
        const row = await recorded(answer);
        expect(row.finishReason).toBe(expected);
        expect(row.errorCode).toBeUndefined();
    });

    const thrownBy = async (thrown: Error, aborted: boolean, onToken?: () => void) => {
        metric.mockClear();
        const controller = new AbortController();
        const fail = async () => { if (aborted) controller.abort(); throw thrown; };
        streamChat.mockImplementation(fail);
        nonStreamChat.mockImplementation(fail);
        await expect(new LLMClient({ model: 'm' }).chat([{ role: 'user', content: '안녕' }], undefined, onToken, { signal: controller.signal })).rejects.toBe(thrown);
        return metric.mock.calls.map(([row]) => row as Record<string, unknown>);
    };

    it.each([['스트림', () => undefined], ['한 번에 받기', undefined]])('답을 받기 전에 끊은 호출도 한 줄 남고 오류는 그대로 나간다 — %s', async (_name, onToken) => {
        const rows = await thrownBy(new APIUserAbortError(), true, onToken);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ model: 'm', finishReason: 'aborted', ttftMs: null });
        expect(rows[0].errorCode).toBeUndefined();
    });

    it.each([
        ['상류가 거절', new APIError(503, undefined, 'request aborted by upstream', undefined), false],
        ['상류가 거절한 뒤 끊음', new APIError(503, undefined, 'request aborted by upstream', undefined), true],
        ['상류에 닿지 못함', new APIConnectionError({ message: 'down' }), false],
        ['상류에 닿지 못한 뒤 끊음', new APIConnectionError({ message: 'down' }), true],
    ])('끊은 것이 아닌 실패는 중단으로 적지 않는다 — %s', async (_name, thrown, aborted) => {
        expect(await thrownBy(thrown, aborted, () => undefined)).toEqual([]);
    });
});
