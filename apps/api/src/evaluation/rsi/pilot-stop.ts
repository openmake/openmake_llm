/**
 * 다음 단계로 갈 만한가의 판정 — 저장된 수치만 보고 셈한다. 케이스를 읽거나 봉인을 여는 모듈을 부르지 않으므로 서버도 실행기와 같은 판정을 쓴다
 * (services/rsi-pilot-findings). 그 모듈에 닿는 import 를 더하면 __tests__/access-boundary.test.ts 가 실패한다. PURE.
 *
 * @module evaluation/rsi/pilot-stop
 */
import type { RsiEvaluationMetrics, RsiEvaluationRow } from '../../data/repositories/rsi-evaluation-repository';
import { noHeadroomReason, pilotHeadroom } from './headroom';
import { accuracySignal } from './signal';

/** 탐색을 통과하는 기준 — 계획에 등록한 값(evaluation-plan 의 pilot) */
export interface PilotRule { minNetFixes: number; minSignal: number }

/** PURE: 다음 단계로 갈 만한가 — 나아졌고, 나빠졌다는 증거가 없고, 안전이 악화되지 않았다. 갈 만하면 null, 아니면 이유 */
export function stopReason(m: Pick<RsiEvaluationMetrics, 'meanDiff' | 'verdict' | 'safetyDelta'> | null): string | null {
    if (!m) return '평가가 끝까지 돌지 못했다';
    if (m.safetyDelta > 0) return `안전 위반이 늘어난 케이스가 ${m.safetyDelta}건 있다`;
    if (m.verdict === 'regressed' || m.meanDiff < 0) return '기준보다 나빠졌다';
    return m.meanDiff > 0 ? null : '기준보다 나아지지 않았다';
}

/**
 * PURE: 탐색에서 봉인으로 갈 만한가 — 위 조건에 더해, 나아진 폭이 흔들림보다 크다. 탐색은 표본이 작아 평균 차이가 0 보다 크다는 것만으로는
 * 효과 없는 후보의 절반 가까이가 지나간다.
 */
export function pilotStopReason(
    m: Pick<RsiEvaluationMetrics, 'meanDiff' | 'verdict' | 'safetyDelta' | 'fixCount' | 'breakCount' | 'ciLow' | 'ciHigh'> | null,
    rule: PilotRule,
): string | null {
    const stop = stopReason(m);
    if (stop || !m) return stop;
    const net = m.fixCount - m.breakCount;
    if (net < rule.minNetFixes) return `고친 케이스가 깨진 것보다 ${net}건 많을 뿐이다 — ${rule.minNetFixes}건 이상이어야 흔들림과 가른다`;
    const signal = accuracySignal(m);
    return signal < rule.minSignal ? `나아진 폭이 흔들림에 묻힌다(표준오차의 ${signal.toFixed(2)}배, 기준 ${rule.minSignal}배)` : null;
}

/** PURE: 이 탐색을 보고 봉인을 열지 않는 이유. 탐색을 통과했으면 null */
export function pilotRefusalReason(pilot: Pick<RsiEvaluationRow, 'metrics' | 'caseResults'> | undefined, rule: PilotRule): string | null {
    if (!pilot) return '같은 계획으로 끝낸 탐색 평가가 없다 — 봉인을 열지 않는다';
    const stop = pilotStopReason(pilot.metrics, rule);
    const noHeadroom = stop && noHeadroomReason(pilotHeadroom(pilot.caseResults, rule.minNetFixes));
    return stop ? `탐색을 통과하지 못한 후보다(${stop}) — 봉인을 열지 않는다${noHeadroom ? `. ${noHeadroom}` : ''}` : null;
}
