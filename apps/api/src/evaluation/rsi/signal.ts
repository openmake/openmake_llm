/**
 * 정확도 차이가 흔들림보다 큰가 — 표준오차는 기록에 남는 95% 구간에서 되짚는다. 기록만으로 같은 판정을 다시 내릴 수 있다. PURE.
 *
 * @module evaluation/rsi/signal
 */
import type { RsiEvaluationMetrics } from '../../data/repositories/rsi-evaluation-repository';

/** 95% 구간의 너비 = 표준오차 × 이 값 */
const CI_WIDTH_IN_SE = 2 * 1.96;

/** 평균 차이 ÷ 표준오차. 흔들림이 없으면(모든 케이스가 똑같이 바뀜) 무한대다 */
export function accuracySignal(m: Pick<RsiEvaluationMetrics, 'meanDiff' | 'ciLow' | 'ciHigh'>): number {
    return m.meanDiff === 0 ? 0 : m.meanDiff / ((m.ciHigh - m.ciLow) / CI_WIDTH_IN_SE);
}
