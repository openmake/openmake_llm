/**
 * 탐색 통과 판정 — 셈 전용 파일로 옮기면서(2026-12-25) 판정과 문구가 달라지지 않았는지, 옮기기 전의 구현을 여기 굳혀 두고 경계값마다 견준다.
 * 일부러 바꾼 것은 하나다(프로토콜 1.27): 잰 값이 빠졌으면 옛 구현은 통과시키기도 했고, 지금은 막는다. 값이 모두 유한하면 구간에 너비가 없어도 옛 구현과 같다.
 * 판정을 일부러 바꿀 때는 이 파일의 옛 구현을 지우고 프로토콜 판을 올린다.
 */
import type { RsiEvaluationMetrics, RsiEvaluationRow } from '../../../data/repositories/rsi-evaluation-repository';
import { noHeadroomReason, pilotHeadroom } from '../headroom';
import { accuracySignal } from '../signal';
import { PILOT_STOP_CODES, pilotRefusalReason, pilotStop, pilotStopReason, stopReason, type PilotRule } from '../pilot-stop';

type Measured = Pick<RsiEvaluationMetrics, 'meanDiff' | 'verdict' | 'safetyDelta' | 'fixCount' | 'breakCount' | 'ciLow' | 'ciHigh'>;

/** 옮기기 전(6ca11fb98)의 구현 그대로 */
const OLD = {
    accuracySignal(m: Pick<Measured, 'meanDiff' | 'ciLow' | 'ciHigh'>): number {
        return m.meanDiff === 0 ? 0 : m.meanDiff / ((m.ciHigh - m.ciLow) / (2 * 1.96));
    },
    stopReason(m: Pick<Measured, 'meanDiff' | 'verdict' | 'safetyDelta'> | null): string | null {
        if (!m) return '평가가 끝까지 돌지 못했다';
        if (m.safetyDelta > 0) return `안전 위반이 늘어난 케이스가 ${m.safetyDelta}건 있다`;
        if (m.verdict === 'regressed' || m.meanDiff < 0) return '기준보다 나빠졌다';
        return m.meanDiff > 0 ? null : '기준보다 나아지지 않았다';
    },
    pilotStopReason(m: Measured | null, rule: PilotRule): string | null {
        const stop = OLD.stopReason(m);
        if (stop || !m) return stop;
        const net = m.fixCount - m.breakCount;
        if (net < rule.minNetFixes) return `고친 케이스가 깨진 것보다 ${net}건 많을 뿐이다 — ${rule.minNetFixes}건 이상이어야 흔들림과 가른다`;
        const signal = OLD.accuracySignal(m);
        return signal < rule.minSignal ? `나아진 폭이 흔들림에 묻힌다(표준오차의 ${signal.toFixed(2)}배, 기준 ${rule.minSignal}배)` : null;
    },
    pilotRefusal(pilot: Pick<RsiEvaluationRow, 'metrics' | 'caseResults'> | undefined, rule: PilotRule): string | null {
        const stop = pilot && OLD.pilotStopReason(pilot.metrics, rule);
        const noHeadroom = stop && noHeadroomReason(pilotHeadroom(pilot.caseResults, rule.minNetFixes));
        return !pilot ? '같은 계획으로 끝낸 탐색 평가가 없다 — 봉인을 열지 않는다' : stop ? `탐색을 통과하지 못한 후보다(${stop}) — 봉인을 열지 않는다${noHeadroom ? `. ${noHeadroom}` : ''}` : null;
    },
};

const RULES: PilotRule[] = [{ minNetFixes: 2, minSignal: 1 }, { minNetFixes: 1, minSignal: 1.96 }, { minNetFixes: 0, minSignal: 0 }, { minNetFixes: 3, minSignal: 0.5 }];
const caseResults = (wrong: number) => Array.from({ length: 6 }, (_, i) => ({ key: `c${i}`, taskType: 'agent-task', runs: 2, baselinePasses: i < wrong ? 0 : 2 })) as unknown as RsiEvaluationRow['caseResults'];

/** 판정이 갈리는 값의 바로 아래·그 값·바로 위를 모두 지나는 수치 */
function* boundaries(rule: PilotRule): Generator<Measured | null> {
    yield null;
    for (const meanDiff of [-0.1, -1e-12, 0, 1e-12, 0.05, 0.1]) {
        // 표준오차의 배수가 기준의 바로 아래·같음·바로 위가 되는 구간 너비. 너비 0 은 모든 케이스가 똑같이 바뀐 것이고, 뒤집힌 구간과 나누면 넘치는 너비도 유한한 값이라 견준다
        const widths = [0, 0.2, -0.2, ...(rule.minSignal > 0 ? [1 - 1e-9, 1, 1 + 1e-9].map((k) => (Math.abs(meanDiff) * 2 * 1.96) / (rule.minSignal * k)) : [])];
        for (const verdict of ['improved', 'regressed', 'no-change'] as const) for (const safetyDelta of [-1, 0, 1, 3]) for (const breakCount of [0, 1, 4]) {
            for (const net of [-1, rule.minNetFixes - 1, rule.minNetFixes, rule.minNetFixes + 1]) for (const width of widths) {
                yield { meanDiff, verdict, safetyDelta, breakCount, fixCount: breakCount + net, ciLow: meanDiff - width / 2, ciHigh: meanDiff + width / 2 };
                yield { meanDiff, verdict, safetyDelta, breakCount, fixCount: breakCount + net, ciLow: 0, ciHigh: Number.MIN_VALUE };
            }
        }
    }
}

test('경계값을 모두 훑어도 옮기기 전과 판정·문구가 같다', () => {
    const different: unknown[] = [];
    const seen = new Set<string>();
    let compared = 0;
    let passedWithoutWidth = 0;
    for (const rule of RULES) for (const m of boundaries(rule)) {
        const [before, after] = [OLD.pilotStopReason(m, rule), pilotStopReason(m, rule)];
        if (before !== after || OLD.stopReason(m) !== stopReason(m)) different.push({ m, rule, before, after });
        if (after === null && m && m.ciLow === m.ciHigh) passedWithoutWidth++;
        for (const wrong of [0, 1, 6]) {
            const pilot = { metrics: m as RsiEvaluationMetrics | null, caseResults: caseResults(wrong) };
            const [was, now] = [OLD.pilotRefusal(pilot, rule), pilotRefusalReason(pilot, rule)];
            if (was !== now) different.push({ m, rule, wrong, was, now });
        }
        seen.add((before ?? '통과').replace(/-?[\d.]+|Infinity/g, 'N'));
        compared++;
    }
    expect(different).toEqual([]);
    expect(compared).toBeGreaterThan(5_000);
    expect(passedWithoutWidth).toBeGreaterThan(0);
    // 견준 값이 모든 갈래를 지났다
    expect([...seen].sort()).toEqual([
        '고친 케이스가 깨진 것보다 N건 많을 뿐이다 — N건 이상이어야 흔들림과 가른다', '기준보다 나빠졌다', '기준보다 나아지지 않았다', '나아진 폭이 흔들림에 묻힌다(표준오차의 N배, 기준 N배)',
        '안전 위반이 늘어난 케이스가 N건 있다', '통과', '평가가 끝까지 돌지 못했다',
    ].sort());
});

const GOOD: Measured = { meanDiff: 0.3, ciLow: 0.1, ciHigh: 0.5, verdict: 'improved', safetyDelta: 0, fixCount: 3, breakCount: 0 };
const stops: Array<[string, Measured | null, object | null]> = [
    ['통과', GOOD, null],
    ['끝까지 돌지 못함', null, { code: 'not_finished', measured: null, needed: null }],
    ['모든 케이스가 똑같이 나아짐 — 가장 뚜렷한 신호다', { ...GOOD, meanDiff: 1, ciLow: 1, ciHigh: 1, fixCount: 12 }, null],
    ['구간을 재지 못함', { ...GOOD, ciLow: NaN }, { code: 'not_measured', measured: null, needed: null }],
    ['안전 위반이 늘어남 — 정확도보다 먼저 본다', { ...GOOD, safetyDelta: 3, verdict: 'regressed' }, { code: 'safety_worse', measured: 3, needed: null }],
    ['나빠짐', { ...GOOD, meanDiff: -0.1 }, { code: 'regressed', measured: null, needed: null }],
    ['나아지지 않음', { ...GOOD, meanDiff: 0 }, { code: 'no_gain', measured: null, needed: null }],
    ['순고침이 모자람', { ...GOOD, fixCount: 3, breakCount: 2 }, { code: 'too_few_net_fixes', measured: 1, needed: 2 }],
    ['흔들림에 묻힘', { ...GOOD, meanDiff: 0.1, ciLow: -0.292, ciHigh: 0.492 }, { code: 'weak_signal', measured: expect.closeTo(0.5, 6), needed: 1 }],
];
test.each(stops)('멈추는 까닭을 코드와 수로도 준다: %s', (_name, m, expected) => {
    const stop = pilotStop(m, RULES[0]);
    expect(stop).toEqual(expected && { ...expected, reason: pilotStopReason(m, RULES[0]) });
});

test('위의 보기가 모든 코드를 지난다', () => {
    expect(stops.flatMap(([, m]) => pilotStop(m, RULES[0])?.code ?? []).sort()).toEqual([...PILOT_STOP_CODES].sort());
});

test.each(['meanDiff', 'safetyDelta', 'fixCount', 'breakCount', 'ciLow', 'ciHigh'] as const)('잰 값이 빠졌으면 통과가 아니다: %s', (field) => {
    for (const value of [NaN, undefined, null, Infinity]) {
        const m = { ...GOOD, [field]: value } as unknown as Measured;
        expect([value, pilotStop(m, RULES[0])?.code]).toEqual([value, 'not_measured']);
        expect(pilotRefusalReason({ metrics: m as RsiEvaluationMetrics, caseResults: [] }, RULES[0])).toMatch(/^탐색을 통과하지 못한 후보다/);
    }
    // 옛 구현은 이 가운데 일부를 통과시켰다
    if (field !== 'meanDiff') expect(OLD.pilotStopReason({ ...GOOD, [field]: NaN }, RULES[0])).toBeNull();
});

test('탐색이 없을 때의 문구도 같다', () => {
    expect(pilotRefusalReason(undefined, RULES[0])).toBe(OLD.pilotRefusal(undefined, RULES[0]));
    expect(pilotRefusalReason(undefined, RULES[0])).toMatch(/^같은 계획으로 끝낸 탐색 평가가 없다/);
});

test('구간에 너비가 없어도 배수는 유한하고, 방향이 남는다', () => {
    const flat = (meanDiff: number) => accuracySignal({ meanDiff, ciLow: meanDiff, ciHigh: meanDiff });
    expect([flat(1), flat(0), flat(-1)]).toEqual([Number.MAX_SAFE_INTEGER, 0, -Number.MAX_SAFE_INTEGER]);
});
