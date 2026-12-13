/**
 * LLMClient 사용량 귀속 — 역할 경로 중복 회귀.
 * 외부 클라이언트(quotaExempt, 역할 해석기가 만든 BYOK·서버 키 클라이언트)는 클라이언트 스스로 원장에 적지 않고 onUsage 한 번만 부른다
 * (원장·사용량 표는 훅을 받은 쪽이 한 번 적는다). 로컬 클라이언트는 llm.local 원장 1회. 공급자 확정 비용은 훅의 costUsdMicros 로 넘긴다.
 */
import type * as ClientModule from '../client';

let metrics: Record<string, unknown> = {};
jest.mock('../model-pool', () => ({ selectModelByCapacityExact: async () => ({ model: 'm', source: 'manual' }), estimateTokens: () => 1 }));
jest.mock('../stream-parser', () => ({ nonStreamChat: async () => ({ role: 'assistant', content: 'ok', metrics }), streamChat: jest.fn() }));
jest.mock('../user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: async () => undefined }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: jest.fn(), classifyLlmError: () => 'unknown' }));
const recordLlmCost = jest.fn(async () => 0);
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: (...a: unknown[]) => recordLlmCost(...(a as [])) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: async () => ({ rows: [] }) }) }));

const { createClient } = require('../client') as typeof ClientModule;
const msgs = [{ role: 'user' as const, content: 'u' }];

beforeEach(() => { recordLlmCost.mockClear(); metrics = { prompt_tokens: 10, completion_tokens: 5 }; });

describe('LLMClient 사용량 귀속 — 호출 1회에 한 곳만 기록', () => {
    test('외부(quotaExempt) 클라이언트는 원장에 직접 적지 않고 onUsage 를 한 번 부른다(확정 비용 포함)', async () => {
        metrics = { prompt_tokens: 10, completion_tokens: 5, cost_usd_micros: 321 };
        const onUsage = jest.fn();
        await createClient({ model: 'm', quotaExempt: true, onUsage }).chat(msgs);
        expect(recordLlmCost).not.toHaveBeenCalled();
        expect(onUsage).toHaveBeenCalledTimes(1);
        expect(onUsage).toHaveBeenCalledWith({ model: 'm', promptTokens: 10, completionTokens: 5, costUsdMicros: 321 });
    });
    test('확정 비용이 없으면 훅에 costUsdMicros 키가 없다(원장이 단가로 매긴다)', async () => {
        const onUsage = jest.fn();
        await createClient({ model: 'm', quotaExempt: true, onUsage }).chat(msgs);
        expect(onUsage.mock.calls[0][0]).not.toHaveProperty('costUsdMicros');
    });
    test('로컬 클라이언트는 llm.local 원장 1회', async () => {
        await createClient({ model: 'm', userId: 'u1' }).chat(msgs);
        expect(recordLlmCost).toHaveBeenCalledTimes(1);
        expect(recordLlmCost).toHaveBeenCalledWith(expect.objectContaining({ external: false, model: 'm', promptTokens: 10, completionTokens: 5, costOwner: 'user' }));
    });
    test('토큰 0 이면 원장·훅 모두 없다', async () => {
        metrics = { prompt_tokens: 0, completion_tokens: 0, cost_usd_micros: 5 };
        const onUsage = jest.fn();
        await createClient({ model: 'm', quotaExempt: true, onUsage }).chat(msgs);
        expect(recordLlmCost).not.toHaveBeenCalled();
        expect(onUsage).not.toHaveBeenCalled();
    });
});
