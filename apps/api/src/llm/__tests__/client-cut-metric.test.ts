/** 다 오기 전에 끊긴 호출은 수치 표에 그렇게 남는다 */
const streamChat = jest.fn();
const nonStreamChat = jest.fn();
const metric = jest.fn();
jest.mock('../user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: async () => undefined }));
jest.mock('../stream-parser', () => ({ streamChat: (...a: unknown[]) => streamChat(...a), nonStreamChat: (...a: unknown[]) => nonStreamChat(...a) }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: (...a: unknown[]) => metric(...a), classifyLlmError: jest.requireActual('../request-metrics').classifyLlmError }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));

import { APIConnectionError, APIError, APIUserAbortError } from 'openai';
import { getProviderCatalogEntry } from '../../config/external-providers';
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

    it.each([
        ['상류가 답하기 전에 중단', () => new APIUserAbortError(), 'aborted', undefined],
        ['상류가 거절', () => new APIError(503, undefined, 'busy', undefined), undefined, 'http_503'],
        ['상류에 닿지 못함', () => new APIConnectionError({ message: 'down' }), undefined, 'connection'],
    ])('던져진 호출도 한 줄 남고 오류는 그대로 나간다 — %s', async (_name, make, finishReason, errorCode) => {
        const thrown = make();
        for (const onToken of [() => undefined, undefined]) {
            metric.mockClear();
            streamChat.mockRejectedValue(thrown);
            nonStreamChat.mockRejectedValue(thrown);
            await expect(new LLMClient({ model: 'm' }).chat([{ role: 'user', content: '안녕' }], undefined, onToken)).rejects.toBe(thrown);
            expect(metric).toHaveBeenCalledTimes(1);
            const row = metric.mock.calls[0][0] as { finishReason?: string; errorCode?: string; ttftMs: number | null };
            expect([row.finishReason, row.errorCode, row.ttftMs]).toEqual([finishReason, errorCode, null]);
        }
    });

    it.each([
        ['로컬', { }, 'local-llm'],
        ['공급자의 주소', { quotaExempt: true, providerId: 'openrouter', baseUrl: getProviderCatalogEntry('openrouter')!.defaultBaseUrl }, 'openrouter'],
        ['사용자가 정한 주소', { quotaExempt: true, providerId: 'openrouter', baseUrl: 'https://example.com/v1' }, 'external'],
        ['공급자를 모름', { quotaExempt: true }, 'external'],
    ])('수치의 공급자 — %s', async (_name, config, providerId) => {
        metric.mockClear();
        nonStreamChat.mockResolvedValue({ role: 'assistant', content: '', metrics: { finish_reason: 'stop' } });
        await new LLMClient({ model: 'm', ...config }).chat([{ role: 'user', content: '안녕' }]);
        expect(metric.mock.calls[0][0]).toMatchObject({ providerId });
    });
});
