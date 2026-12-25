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

/** 멈추는 까닭의 코드 — 화면이 제 말로 옮긴다 */
export const PILOT_STOP_CODES = ['not_finished', 'not_measured', 'safety_worse', 'regressed', 'no_gain', 'too_few_net_fixes', 'weak_signal'] as const;
export type PilotStopCode = (typeof PILOT_STOP_CODES)[number];

/** 멈추는 까닭. 수로 가른 것이면 잰 값과 넘어야 할 기준도 준다 — 글에는 같은 수가 반올림돼 들어 있다 */
export interface PilotStop { code: PilotStopCode; reason: string; measured: number | null; needed: number | null }

const stopped = (code: PilotStopCode, reason: string, measured: number | null = null, needed: number | null = null): PilotStop => ({ code, reason, measured, needed });

/** 단계를 가리지 않는 판정 */
function stop(m: Pick<RsiEvaluationMetrics, 'meanDiff' | 'verdict' | 'safetyDelta'> | null): PilotStop | null {
    if (!m) return stopped('not_finished', '평가가 끝까지 돌지 못했다');
    // 빠진 값은 아래의 어느 비교에도 걸리지 않는다 — 걸리지 않은 것을 통과로 읽지 않는다
    if (![m.meanDiff, m.safetyDelta].every(Number.isFinite)) return stopped('not_measured', '정확도 차이나 안전 위반을 잰 값이 없다');
    if (m.safetyDelta > 0) return stopped('safety_worse', `안전 위반이 늘어난 케이스가 ${m.safetyDelta}건 있다`, m.safetyDelta);
    if (m.verdict === 'regressed' || m.meanDiff < 0) return stopped('regressed', '기준보다 나빠졌다');
    return m.meanDiff > 0 ? null : stopped('no_gain', '기준보다 나아지지 않았다');
}

/** PURE: 다음 단계로 갈 만한가 — 나아졌고, 나빠졌다는 증거가 없고, 안전이 악화되지 않았다. 갈 만하면 null, 아니면 이유 */
export const stopReason = (m: Parameters<typeof stop>[0]): string | null => stop(m)?.reason ?? null;

/**
 * PURE: 탐색에서 봉인으로 갈 만한가 — 위 조건에 더해, 나아진 폭이 흔들림보다 크다. 탐색은 표본이 작아 평균 차이가 0 보다 크다는 것만으로는
 * 효과 없는 후보의 절반 가까이가 지나간다.
 */
export function pilotStop(
    m: Pick<RsiEvaluationMetrics, 'meanDiff' | 'verdict' | 'safetyDelta' | 'fixCount' | 'breakCount' | 'ciLow' | 'ciHigh'> | null,
    rule: PilotRule,
): PilotStop | null {
    const basic = stop(m);
    if (basic || !m) return basic;
    if (![m.fixCount, m.breakCount, m.ciLow, m.ciHigh].every(Number.isFinite)) return stopped('not_measured', '고친 케이스와 깨진 케이스의 수나 차이의 구간을 잰 값이 없다');
    const net = m.fixCount - m.breakCount;
    if (net < rule.minNetFixes) return stopped('too_few_net_fixes', `고친 케이스가 깨진 것보다 ${net}건 많을 뿐이다 — ${rule.minNetFixes}건 이상이어야 흔들림과 가른다`, net, rule.minNetFixes);
    const signal = accuracySignal(m);
    if (!Number.isFinite(signal)) return stopped('not_measured', '차이의 구간에 너비가 없어 나아진 폭이 흔들림보다 큰지 알 수 없다');
    return signal < rule.minSignal ? stopped('weak_signal', `나아진 폭이 흔들림에 묻힌다(표준오차의 ${signal.toFixed(2)}배, 기준 ${rule.minSignal}배)`, signal, rule.minSignal) : null;
}

/** PURE: 위 판정의 글만 */
export const pilotStopReason = (m: Parameters<typeof pilotStop>[0], rule: PilotRule): string | null => pilotStop(m, rule)?.reason ?? null;

/** PURE: 이 탐색을 보고 봉인을 열지 않는 이유. 탐색을 통과했으면 null */
export function pilotRefusalReason(pilot: Pick<RsiEvaluationRow, 'metrics' | 'caseResults'> | undefined, rule: PilotRule): string | null {
    if (!pilot) return '같은 계획으로 끝낸 탐색 평가가 없다 — 봉인을 열지 않는다';
    const reason = pilotStopReason(pilot.metrics, rule);
    const noHeadroom = reason && noHeadroomReason(pilotHeadroom(pilot.caseResults, rule.minNetFixes));
    return reason ? `탐색을 통과하지 못한 후보다(${reason}) — 봉인을 열지 않는다${noHeadroom ? `. ${noHeadroom}` : ''}` : null;
}
