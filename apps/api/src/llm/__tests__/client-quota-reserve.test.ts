/** 사용량 예약의 추정치 — 도구 호출 인자·클라이언트의 도구 정의·출력 상한이 들어가고, 수가 아닌 상한이 예약을 없애지 않는다 */
const reserve = jest.fn(async (_user: unknown, _estimate: number) => ({ id: 'r' }));
const nonStreamChat = jest.fn();
jest.mock('../user-quota', () => ({
    reserveUserQuota: (u: unknown, e: number) => reserve(u, e), settleUserQuota: async () => undefined,
}));
jest.mock('../stream-parser', () => ({ nonStreamChat: (...a: unknown[]) => nonStreamChat(...a), streamChat: jest.fn() }));
jest.mock('../request-metrics', () => ({ recordLlmRequestMetric: jest.fn(), classifyLlmError: () => 'unknown' }));
jest.mock('../../services/cost/cost-ledger-service', () => ({ recordLlmCost: jest.fn(async () => 0) }));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query: jest.fn(async () => ({ rows: [] })) }) }));

import { LLMClient } from '../client';
import type { ChatMessage, ToolDefinition } from '../types';

const user: ChatMessage = { role: 'user', content: '안녕' };
const calling = (args: Record<string, unknown>): ChatMessage => ({ role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { name: 'write', arguments: args } }] });
const tools = [{ type: 'function', function: { name: 'write', description: 'x'.repeat(4000), parameters: { type: 'object', properties: {} } } }] as ToolDefinition[];
const client = () => new LLMClient({ model: 'm', userId: '11' });
const estimate = async (...args: Parameters<LLMClient['chat']>): Promise<number> => {
    reserve.mockClear();
    await client().chat(...args);
    return reserve.mock.calls[0][1];
};

beforeEach(() => {
    nonStreamChat.mockReset().mockResolvedValue({ role: 'assistant', content: 'ok', metrics: { prompt_tokens: 30, completion_tokens: 4 } });
});

describe('LLMClient 사용량 예약', () => {
    it('지난 도구 호출의 인자를 센다', async () => {
        const small = await estimate([user, calling({ text: 'a' })]);
        const large = await estimate([user, calling({ text: 'a'.repeat(8000) })]);
        expect(large - small).toBeGreaterThan(500);
    });

    it('클라이언트가 보낸 도구 정의를 센다 — 서버의 도구는 그대로다', async () => {
        const without = await estimate([user]);
        expect(await estimate([user], undefined, undefined, { tools })).toBe(without);
        expect(await estimate([user], undefined, undefined, { tools, clientTools: true })).toBeGreaterThan(without + 250);
    });

    it('출력 상한을 예약하고, 수가 아니면 서버의 값을 쓴다', async () => {
        const base = await estimate([user]);
        expect(await estimate([user], { num_predict: 100_000 })).toBeGreaterThan(100_000);
        expect(await estimate([user], { num_predict: '100' as unknown as number })).toBe(base);
    });
});
