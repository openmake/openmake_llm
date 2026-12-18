/**
 * 호출 한도(429) 대기 판정 — 횟수·간격·Retry-After·합계 상한·작업 예산, 기다려도 풀리지 않는 한도는 기다리지 않는다.
 */
jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return {
        ...actual,
        AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, TURN_RATE_LIMIT_WAIT_MAX: 2, TURN_RATE_LIMIT_WAIT_BASE_MS: 30_000, TURN_RATE_LIMIT_WAIT_TOTAL_MS: 180_000 },
    };
});

import { rateLimitWaitMs } from '../rate-limit-wait';
import { ProviderError } from '../../../providers/provider-errors';
import { isLastingQuotaError, mapOpenAIError } from '../../../providers/openai-compat-errors';

const rate429 = (over: Record<string, unknown> = {}) => Object.assign(new Error('429 Rate limit reached for requests per min'), { status: 429 }, over);

describe('rateLimitWaitMs', () => {
    it('Retry-After 가 없으면 간격 × 2^대기 횟수, 상한 횟수에 닿으면 null', () => {
        expect(rateLimitWaitMs(rate429(), { waits: 0, elapsedMs: 0 })).toBe(30_000);
        expect(rateLimitWaitMs(rate429(), { waits: 1, elapsedMs: 40_000 })).toBe(60_000);
        expect(rateLimitWaitMs(rate429(), { waits: 2, elapsedMs: 100_000 })).toBeNull();
    });

    it('Retry-After(초·HTTP-date)를 존중하고, 0 이면 곧바로 다시 부른다', () => {
        expect(rateLimitWaitMs(rate429({ headers: { 'retry-after': '7' } }), { waits: 0, elapsedMs: 0 })).toBe(7_000);
        expect(rateLimitWaitMs(rate429({ headers: { 'retry-after': '0' } }), { waits: 0, elapsedMs: 0 })).toBe(0);
        const at = new Date(Date.now() + 20_000).toUTCString();
        expect(rateLimitWaitMs(rate429({ headers: { 'retry-after': at } }), { waits: 0, elapsedMs: 0 })).toBeGreaterThan(15_000);
    });

    it('합계 상한 — 남은 시간까지만 기다리고, Retry-After 가 남은 시간보다 길면 기다리지 않는다', () => {
        expect(rateLimitWaitMs(rate429(), { waits: 1, elapsedMs: 150_000 })).toBe(30_000);
        expect(rateLimitWaitMs(rate429(), { waits: 1, elapsedMs: 180_000 })).toBeNull();
        expect(rateLimitWaitMs(rate429({ headers: { 'retry-after': '200' } }), { waits: 0, elapsedMs: 0 })).toBeNull();
    });

    it('작업 시간 예산 안에서만', () => {
        expect(rateLimitWaitMs(rate429(), { waits: 0, elapsedMs: 0, budgetLeftMs: 10_000 })).toBe(10_000);
        expect(rateLimitWaitMs(rate429(), { waits: 0, elapsedMs: 0, budgetLeftMs: 0 })).toBeNull();
        expect(rateLimitWaitMs(rate429({ headers: { 'retry-after': '20' } }), { waits: 0, elapsedMs: 0, budgetLeftMs: 10_000 })).toBeNull();
    });

    it.each([
        ['code insufficient_quota', rate429({ code: 'insufficient_quota' })],
        ['type insufficient_quota', rate429({ type: 'insufficient_quota' })],
        ['요금제·결제 확인 문구', Object.assign(new Error('429 You exceeded your current quota, please check your plan and billing details.'), { status: 429 })],
        ['잔액 부족 문구', Object.assign(new Error('429 credit insufficient balance: balance=0'), { status: 429 })],
        ['분류된 INSUFFICIENT_CREDIT', new ProviderError('INSUFFICIENT_CREDIT', '잔액 부족')],
    ])('기다려도 풀리지 않는 한도(%s)는 기다리지 않는다', (_l, err) => {
        expect(isLastingQuotaError(err)).toBe(true);
        expect(rateLimitWaitMs(err, { waits: 0, elapsedMs: 0 })).toBeNull();
    });

    it('구분할 수 없는 429·분류된 QUOTA_EXCEEDED 는 기다린다', () => {
        expect(isLastingQuotaError(rate429())).toBe(false);
        expect(isLastingQuotaError(new ProviderError('QUOTA_EXCEEDED', '한도'))).toBe(false);
        expect(rateLimitWaitMs(new ProviderError('QUOTA_EXCEEDED', '한도'), { waits: 0, elapsedMs: 0 })).toBe(30_000);
    });
});

describe('mapOpenAIError — 429', () => {
    it('잔액·월 한도 소진 429 는 INSUFFICIENT_CREDIT, 분당 한도 429 는 종전대로 QUOTA_EXCEEDED', () => {
        expect(mapOpenAIError(rate429({ code: 'insufficient_quota' })).code).toBe('INSUFFICIENT_CREDIT');
        expect(mapOpenAIError(rate429()).code).toBe('QUOTA_EXCEEDED');
    });
});
