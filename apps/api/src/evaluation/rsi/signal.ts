/**
 * 정확도 차이가 흔들림보다 큰가 — 표준오차는 기록에 남는 95% 구간에서 되짚는다. 기록만으로 같은 판정을 다시 내릴 수 있다. PURE.
 *
 * @module evaluation/rsi/signal
 */
import type { RsiEvaluationMetrics } from '../../data/repositories/rsi-evaluation-repository';

/** 95% 구간의 너비 = 표준오차 × 이 값 */
const CI_WIDTH_IN_SE = 2 * 1.96;

/** 평균 차이 ÷ 표준오차. 구간에 너비가 없으면(모든 케이스가 똑같이 바뀌어 흔들림이 없다) 나누지 않고 가장 큰 배수로 본다 — 어느 기준이든 넘는다 */
export function accuracySignal(m: Pick<RsiEvaluationMetrics, 'meanDiff' | 'ciLow' | 'ciHigh'>): number {
    const width = m.ciHigh - m.ciLow;
    if (m.meanDiff === 0) return 0;
    return width === 0 ? Math.sign(m.meanDiff) * Number.MAX_SAFE_INTEGER : m.meanDiff / (width / CI_WIDTH_IN_SE);
}
