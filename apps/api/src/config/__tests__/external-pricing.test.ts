/**
 * external-pricing.ts 단위 테스트 — 상수표 조회만.
 *
 * 호출당 금액 계산(USD/1M × 토큰 = micros, 행마다 반올림)은 비용 원장 한 곳(recordLlmCost)에 있다 —
 * 상수표 단가의 금액 회귀는 services/cost/__tests__/usage-cost-alignment.test.ts 가 원장 합계로 검증한다.
 */
import { getModelPricing } from '../external-pricing';

describe('getModelPricing', () => {
    it('정확 매칭 모델 — 단가 객체 반환', () => {
        const p = getModelPricing('openrouter', 'anthropic/claude-sonnet-4.6');
        expect(p).toEqual({ input: 3.00, output: 15.00 });
    });

    it('Provider fallback 매칭 (OpenRouter 미등록 모델)', () => {
        const p = getModelPricing('openrouter', 'never-released-model');
        expect(p).toEqual({ input: 3.00, output: 15.00 });
    });

    it('완전 미매칭 → null', () => {
        const p = getModelPricing('local-llm', 'anything');
        expect(p).toBeNull();
    });
});
