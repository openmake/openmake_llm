/** 다 오기 전에 끊긴 호출은 수치 표에 그렇게 남는다 */
const streamChat = jest.fn();
const metric = jest.fn();
jest.mock('../user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: async () => undefined }));
jest.mock('../stream-parser', () => ({ streamChat: (...a: unknown[]) => streamChat(...a), nonStreamChat: jest.fn() }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: (...a: unknown[]) => metric(...a), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));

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
});
