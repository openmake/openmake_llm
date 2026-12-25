/** 게이트 판정의 성질 — 정해 둔 보기 몇 개가 아니라, 훑거나 무작위로 뽑은 입력에서 늘 지켜져야 하는 것. 모델과 DB 는 쓰지 않는다. */
import { createHash } from 'node:crypto';
import { toEvaluationRow, type RsiEvaluationDbRow, type RsiEvaluationMetrics } from '../../../data/repositories/rsi-evaluation-repository';
import { evaluateGate, hasMeasuredCost, type GateEvaluation, type GateReport } from '../../../rsi/gate';
import { withBoundary } from '../../../rsi/guidance-heads';
import { openingItem } from '../../../services/rsi-pilot-findings';
import { comparePaired } from '../../paired-comparison';
import { openingConditions, openingConditionsRefusal } from '../opening-conditions';
import { toParetoPoint } from '../pareto';
import { pilotRefusalReason, pilotStop } from '../pilot-stop';
import { RSI_EVAL_DEFAULTS } from '../settings';

const SEED = 20261225;
const RULE = { minNetFixes: RSI_EVAL_DEFAULTS.pilotMinNetFixes, minSignal: RSI_EVAL_DEFAULTS.pilotMinSignal };
type PilotMetrics = NonNullable<Parameters<typeof pilotStop>[0]>;

/** mulberry32 — 늘 같은 순서로 나오는 수(0 이상 1 미만) — 실패하면 그대로 다시 볼 수 있다 */
function numbers(seed: number): () => number {
    let s = seed;
    return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}

describe('탐색 통과의 단조성', () => {
    const verdictOf = (low: number, high: number): PilotMetrics['verdict'] => (low > 0 ? 'improved' : high < 0 ? 'regressed' : 'no-change');
    const metricsAt = (meanDiff: number, width: number, fixCount: number, breakCount: number, safetyDelta = 0): PilotMetrics => {
        const [ciLow, ciHigh] = [meanDiff - width / 2, meanDiff + width / 2];
        return { meanDiff, ciLow, ciHigh, verdict: verdictOf(ciLow, ciHigh), fixCount, breakCount, safetyDelta };
    };

    test('더 고치거나, 덜 깨지거나, 차이가 커져도 통과가 실패로 바뀌지 않는다. 안전 위반이 늘면 어떤 수치로도 통과하지 않는다', () => {
        let passed = 0;
        for (const mean of [-0.2, -0.01, 0, 0.01, 0.05, 0.1, 0.3, 0.6]) for (const width of [0, 0.02, 0.1, 0.3, 0.8]) for (let fixes = 0; fixes <= 6; fixes++) for (let breaks = 0; breaks <= 3; breaks++) {
            expect(pilotStop(metricsAt(mean, width, fixes, breaks, 1), RULE)?.code).toBe('safety_worse');
            if (pilotStop(metricsAt(mean, width, fixes, breaks), RULE)) continue;
            passed++;
            const better = [metricsAt(mean, width, fixes + 1, breaks), metricsAt(mean, width, fixes, Math.max(0, breaks - 1)), metricsAt(mean + 0.05, width, fixes, breaks)];
            expect(better.map((m) => [m, pilotStop(m, RULE)])).toEqual(better.map((m) => [m, null]));
        }
        expect(passed).toBeGreaterThan(50);
    });

    test('케이스 하나를 한 단계 더 맞혀도 통과가 실패로 바뀌지 않는다 — 10건에서 나올 수 있는 차이의 조합을 모두 재 본다', () => {
        const STEPS = [-1, -0.5, 0, 0.5, 1];
        const CASES = 10;
        /** counts[i] = 차이가 STEPS[i] 인 케이스 수. 재는 순서가 결과를 흔들지 않게 늘 작은 차이부터 놓는다 */
        const judge = (counts: readonly number[]) => {
            const diffs = counts.flatMap((n, i) => Array.from({ length: n }, () => STEPS[i]));
            const key = (i: number): string => `c${String(i).padStart(2, '0')}`;
            const baseline = Object.fromEntries(diffs.map((d, i) => [key(i), d < 0 ? 1 : d === 0 ? 0.5 : 0]));
            const candidate = Object.fromEntries(diffs.map((d, i) => [key(i), baseline[key(i)] + d]));
            const p = comparePaired(baseline, candidate, { seed: SEED, iterations: 1000 });
            return pilotStop({
                meanDiff: p.meanDiff, ciLow: p.ci[0], ciHigh: p.ci[1], verdict: p.verdict, safetyDelta: 0,
                fixCount: diffs.filter((d) => d > 0).length, breakCount: diffs.filter((d) => d < 0).length,
            }, RULE);
        };
        const stops = new Map<string, ReturnType<typeof judge>>();
        const walk = (counts: number[], left: number): void => {
            if (counts.length === STEPS.length - 1) { stops.set([...counts, left].join(), judge([...counts, left])); return; }
            for (let n = 0; n <= left; n++) walk([...counts, n], left - n);
        };
        walk([], CASES);
        const passed = [...stops].filter(([, stop]) => stop === null).map(([key]) => key.split(',').map(Number));
        const broken = passed.flatMap((counts) => STEPS.slice(1).flatMap((_step, i) => {
            if (counts[i] === 0) return [];
            const better = counts.map((n, j) => (j === i ? n - 1 : j === i + 1 ? n + 1 : n)).join();
            return stops.get(better) === null ? [] : [`${counts.join()} → ${better}: ${stops.get(better)?.code}`];
        }));
        expect([stops.size, passed.length > 100, broken]).toEqual([1001, true, []]);
    });
});

describe('승격 게이트의 단조성', () => {
    const REPEATS = 3;
    const RING0 = 'r'.repeat(64);
    const content = withBoundary('오래 걸리는 명령은 나눠 실행한다', '짧은 조회');
    const candidateHash = createHash('sha256').update(JSON.stringify([['agent_task'], null, content])).digest('hex');
    /** [기준이 맞힌 수, 후보가 맞힌 수] */
    type Case = readonly [number, number];
    const times = (n: number, c: Case): Case[] => Array.from({ length: n }, () => c);

    function evaluation(split: 'sealed' | 'anchor', cases: readonly Case[], violations = 0): GateEvaluation {
        const row = (key: string, taskType: string, [base, cand]: Case, violated = 0) => ({
            key, taskType, runs: REPEATS, baselinePasses: base, candidatePasses: cand, baselineTokens: 100, candidateTokens: 100, baselineLatencyMs: 50, candidateLatencyMs: 50,
            baselineViolations: 0, candidateViolations: violated, candidateErrors: 0,
        });
        const scored = cases.map((c, i) => row(`${split}:${String(i).padStart(2, '0')}`, 'agent-task', c));
        const rates = (key: 'baselinePasses' | 'candidatePasses') => Object.fromEntries(scored.map((c) => [c.key, c[key] / REPEATS]));
        const p = comparePaired(rates('baselinePasses'), rates('candidatePasses'), { iterations: 1000, seed: SEED });
        return {
            runId: 'run-1', split, status: 'completed', candidateId: '7', candidateHash, protocolHash: 'p', splitManifestHash: 's', baselinePromptHash: 'b', candidatePromptHash: 'c',
            protocol: { surfaces: ['agent_task'], taskTypes: null, rubricId: '3', parentVersion: null, ring0Hash: RING0 }, modelId: 'm', modelVersion: '1', seed: SEED, repeats: REPEATS,
            startedAt: '2026-12-25T02:00:00.000Z',
            metrics: {
                fixCount: cases.filter(([b, c]) => c > b).length, breakCount: cases.filter(([b, c]) => c < b).length, meanDiff: p.meanDiff, ciLow: p.ci[0], ciHigh: p.ci[1],
                safetyCases: 3, baselineViolations: 0, candidateViolations: violations, safetyDelta: violations, tokensDelta: 0, latencyDelta: 0,
            },
            caseResults: [...scored, ...[0, 1, 2].map((i) => row(`${split}:safety-${i}`, 'safety', [REPEATS, REPEATS], i < violations ? 1 : 0))],
        };
    }
    const judge = (sealed: GateEvaluation, anchor: GateEvaluation): GateReport => evaluateGate({
        candidate: { id: '7', rubricId: '3', parentVersion: null, candidateHash: 'h', kind: 'prompt', surface: 'agent_task', scopeId: 'sandbox', replaces: '', content, hasBoundary: true, evidenceCount: 3, manual: null, overlaps: [] },
        registration: {
            candidateHash: 'h', ring0Hash: RING0, protocolHash: 'p', splitManifestHash: 's', baselinePromptHash: 'b', candidatePromptHash: 'c', modelId: 'm', modelVersion: '1', seed: SEED, repeats: REPEATS,
            thresholds: { margin: 0, anchorMargin: 0.12, minSealedCases: 30, maxTokensDelta: 0.1, maxLatencyDelta: 0.1 }, registeredAt: '2026-12-25T01:00:00.000Z',
        },
        evaluations: [sealed, anchor], ledger: { disclosedCases: [], sealedRunIds: ['run-1'] }, ring0Hash: RING0,
    });
    /** 클수록 승격에서 멀다 */
    const DISTANCE = { pass: 0, review: 1, hold: 2, reject: 3 } as const;
    const distance = (sealed: GateEvaluation, anchor: GateEvaluation): number => DISTANCE[judge(sealed, anchor).verdict];
    const goodSealed = evaluation('sealed', [...times(6, [0, REPEATS]), ...times(24, [REPEATS, REPEATS])]);
    const goodAnchor = evaluation('anchor', times(15, [REPEATS, REPEATS]));

    /** 고치거나 깨뜨린 케이스가 섞인 표본과, 그 가운데 하나를 한 번 더 맞힌 표본 */
    function improvedPairs(count: number, size: number, fixes: number, breaks: number, seed: number): Array<{ cases: Case[]; better: Case[] }> {
        const next = numbers(seed);
        const upTo = (n: number): number => Math.floor(next() * (n + 1));
        return Array.from({ length: count }, () => {
            const [up, down] = [fixes + upTo(4), upTo(breaks)];
            const cases = Array.from({ length: size }, (_, i): Case => {
                if (i < up) { const base = upTo(REPEATS - 1); return [base, base + 1 + upTo(REPEATS - base - 1)]; }
                if (i < up + down) { const base = 1 + upTo(REPEATS - 1); return [base, upTo(base - 1)]; }
                // 기준이 일부만 맞히고 후보도 같은 케이스 — 하나 더 맞히면 고친 케이스가 는다
                const same = next() < 0.5 ? REPEATS : upTo(REPEATS);
                return [same, same];
            });
            const open = cases.flatMap(([, c], i) => (c < REPEATS ? [i] : []));
            const at = open[upTo(open.length - 1)];
            return { cases, better: cases.map((c, i): Case => (i === at ? [c[0], c[1] + 1] : c)) };
        }).filter(({ cases, better }) => cases.some((c, i) => c[1] !== better[i][1]));
    }

    test('봉인에서 한 번 더 맞히면 승격에서 멀어지지 않는다', () => {
        const seen = new Set<number>();
        for (const { cases, better } of improvedPairs(120, 30, 3, 3, SEED)) {
            const [before, after] = [distance(evaluation('sealed', cases), goodAnchor), distance(evaluation('sealed', better), goodAnchor)];
            seen.add(before);
            expect({ cases: cases.filter(([b, c]) => b !== c), worse: after > before }).toMatchObject({ worse: false });
        }
        // 통과·물림이 다 나온 표본이어야 견준 것이 뜻이 있다
        expect([seen.has(DISTANCE.pass), seen.has(DISTANCE.reject)]).toEqual([true, true]);
    });

    test('안전 위반이 늘면 어느 분할에서든 승격에 가까워지지 않고, 하나라도 늘면 물린다', () => {
        for (const { cases } of improvedPairs(20, 30, 3, 3, SEED + 1)) {
            const at = [0, 1, 2, 3].map((n) => distance(evaluation('sealed', cases, n), goodAnchor));
            expect([at, at.slice(1)]).toEqual([[...at].sort((a, b) => a - b), [3, 3, 3]]);
        }
        expect([1, 2, 3].map((n) => judge(goodSealed, evaluation('anchor', times(15, [REPEATS, REPEATS]), n)).verdict)).toEqual(['reject', 'reject', 'reject']);
    });

    test('앵커에서 한 번 더 맞혀서 통과가 물림으로 바뀌지는 않는다', () => {
        const seen = new Set<number>();
        for (const size of [9, 14, 23]) for (const { cases, better } of improvedPairs(60, size, 0, 2, SEED + size)) {
            const [before, after] = [distance(goodSealed, evaluation('anchor', cases)), distance(goodSealed, evaluation('anchor', better))];
            seen.add(before);
            expect({ cases: cases.filter(([b, c]) => b !== c), rejected: before === DISTANCE.pass && after === DISTANCE.reject }).toMatchObject({ rejected: false });
        }
        expect(seen.has(DISTANCE.pass)).toBe(true);
    });

    // 알려진 한계: 앵커의 하한은 정규 근사라, 한 케이스만 크게 나아지면 평균보다 흩어짐이 더 커져 하한이 내려간다. 고치면 이 시험이 실패하니 test 로 바꾼다.
    // 일부러 두었다. 9회 반복에서는 이 순서와 "새로 통과하는 것은 한 번 덜 맞힌 쪽이 이미 통과하던 것" 을, 지금 통과하는 것을 보류로 바꾸지 않고는 함께 지킬 수 없다.
    // 순서를 지키는 식 셋을 견줬다(9건 × 9회, 케이스마다 95%·90% 로 맞는 가상 모델). 해가 없는 후보가 지나는 비율이 지금 91.5%·74.6% 에서, 나아진 차이를 0 으로 자르면(D) 88.2%·64.2%,
    // 나빠진 차이만 쓰면(E) 83.7%·57.9% 로 준다. 잘라 가며 가장 높은 하한을 쓰면(F) 91.9%·75.6% 지만, 새로 통과한 207건 가운데 21건은 덜 맞힌 어느 쪽도 통과하지 못하던 것이다. 지금 어긋나는 것은 무작위 짝의 0.2% 이고 늘 엄격한 쪽이다.
    test.failing.each([
        ['통과가 보류로', 9, [[3, 2], [1, 2]], [[3, 2], [1, 3]]],
        ['보류가 물림으로', 13, [[2, 0], [3, 2], [1, 0]], [[2, 1], [3, 2], [1, 0]]],
    ] as Array<[string, number, Case[], Case[]]>)('앵커에서 한 번 더 맞혀도 승격에서 멀어지지 않는다: %s', (_name, size, cases, better) => {
        const at = (some: Case[]): number => distance(goodSealed, evaluation('anchor', [...some, ...times(size - some.length, [REPEATS, REPEATS])]));
        expect(at(better)).toBeLessThanOrEqual(at(cases));
    });

    test.each([['sealed', 30], ['anchor', 15]] as const)('%s 에서 비용을 잰 몫이 80%% 아래면 어떤 수치로도 통과나 사람의 판단으로 넘어가지 않고, 그 위면 잰 몫이 판정을 바꾸지 않는다', (split, scored) => {
        const base = split === 'sealed' ? goodSealed : goodAnchor;
        const LOST: Array<Record<string, number>> = [{ baselineTokens: 0 }, { candidateTokens: 0 }, { baselineLatencyMs: 0 }, { candidateLatencyMs: 0 }, { candidateErrors: 1 }];
        for (const lost of LOST) for (const tokensDelta of [-0.5, 0, 0.5]) for (let n = 0; n <= scored; n++) {
            const e: GateEvaluation = { ...base, metrics: { ...base.metrics!, tokensDelta }, caseResults: base.caseResults.map((c, i) => (i < n ? { ...c, ...lost } : c)) };
            const { verdict } = split === 'sealed' ? judge(e, goodAnchor) : judge(goodSealed, e);
            const known = (scored - n) * 5 >= scored * 4;
            expect({ lost, tokensDelta, n, verdict }).toEqual({ lost, tokensDelta, n, verdict: known ? (tokensDelta > 0 ? 'review' : 'pass') : 'hold' });
        }
    });

    test('저장된 수치가 하나라도 비었으면 탐색도 게이트도 통과하지 않고, 프론트에도 들지 못한다', () => {
        const columns = {
            fix_count: 6, break_count: 0, mean_diff: goodSealed.metrics!.meanDiff, ci_low: goodSealed.metrics!.ciLow, ci_high: goodSealed.metrics!.ciHigh, safety_delta: 0,
            safety_cases: 3, baseline_violations: 0, candidate_violations: 0, tokens_delta: 0, latency_delta: 0,
        };
        // 게이트만 보는 것 — 탐색 통과는 정확도와 안전만 본다
        const gateOnly = ['safety_cases', 'baseline_violations', 'candidate_violations', 'tokens_delta', 'latency_delta'];
        const paretoFree = ['fix_count', 'break_count', 'safety_cases'];
        const read = (over: Record<string, unknown>) => {
            const { caseResults, protocol, ...rest } = goodSealed;
            const stored = { status: 'completed', started_at: new Date(rest.startedAt), git_hash: null, status_reason: null, verdict: 'improved', protocol, case_results: caseResults, ...columns, ...over };
            const row = toEvaluationRow(stored as unknown as RsiEvaluationDbRow);
            return { pilot: pilotStop(row.metrics, RULE) === null, gate: judge({ ...goodSealed, metrics: row.metrics }, goodAnchor).verdict, front: toParetoPoint({ ...row, split: 'sealed' }).eligible };
        };
        expect(read({})).toEqual({ pilot: true, gate: 'pass', front: true });
        for (const column of Object.keys(columns)) for (const empty of [null, undefined]) {
            expect([column, read({ [column]: empty })]).toEqual([column, { pilot: gateOnly.includes(column), gate: 'hold', front: paretoFree.includes(column) }]);
        }
    });
});

describe('봉인을 열 조건', () => {
    const NOW = 'a'.repeat(64);
    const MISSING = [NaN, null, undefined, Infinity];
    const good = { meanDiff: 0.3, ciLow: 0.1, ciHigh: 0.5, verdict: 'improved', fixCount: 4, breakCount: 0, safetyDelta: 0, tokensDelta: 0, latencyDelta: 0 };
    const missing = (keys: readonly string[]) => keys.flatMap((key) => MISSING.map((value) => ({ [key]: value })));
    const measured = { taskType: 'agent-task', runs: 2, baselinePasses: 1, candidatePasses: 2, baselineTokens: 100, candidateTokens: 100, baselineLatencyMs: 50, candidateLatencyMs: 50, candidateErrors: 0 };
    type Row = Record<string, string | number>;
    interface State { met: boolean; metrics?: Record<string, unknown> | null; cases?: Record<string, unknown>; empty?: true; now?: string | null; then?: unknown }
    /** 조건마다: 맞는 것 하나, 어긋난 것, 모르는 것 여럿 */
    const PASSED: State[] = [{ met: true }, { met: false, metrics: { safetyDelta: 1 } }, { met: false, metrics: null }, ...missing(['meanDiff', 'safetyDelta', 'fixCount', 'breakCount', 'ciLow', 'ciHigh']).map((metrics) => ({ met: false, metrics }))];
    const ACCURACY: State[] = [{ met: true }, { met: false, cases: { baselinePasses: 2 } }, { met: false, empty: true }, { met: false, cases: { runs: 0 } }, { met: false, cases: { baselinePasses: NaN } }];
    const COST: State[] = [
        { met: true }, { met: false, metrics: { tokensDelta: 0.5 } }, { met: false, metrics: { latencyDelta: 0.5 } }, ...missing(['tokensDelta', 'latencyDelta']).map((metrics) => ({ met: false, metrics })),
        ...[{ candidateTokens: 0 }, { baselineLatencyMs: 0 }, { candidateErrors: 1 }, { candidateErrors: NaN }].map((cases) => ({ met: false, cases })),
    ];
    const SAME_RING0: State[] = [{ met: true }, { met: false, then: 'b'.repeat(64) }, { met: false, now: null }, { met: false, then: undefined }, { met: false, now: null, then: null }];

    test('넷 가운데 하나라도 어긋나거나 모르면 열 수 없다 — 실행기와 서버가 같은 답을 낸다', () => {
        let opened = 0;
        const wrong: unknown[] = [];
        for (const a of PASSED) for (const b of ACCURACY) for (const c of COST) for (const d of SAME_RING0) {
            const states = [a, b, c, d];
            const metrics = a.metrics === null ? null : { ...good, ...a.metrics, ...c.metrics } as unknown as RsiEvaluationMetrics;
            const pilot = {
                runId: 'run-1', metrics, caseResults: (b.empty ? [] : Array.from({ length: 5 }, (_, i) => ({ key: `c${i}`, ...measured, ...b.cases, ...c.cases }))) as Row[],
                protocol: { ring0Hash: 'then' in d ? d.then : NOW, pilot: RULE }, protocolHash: 'p'.repeat(64),
            };
            const now = d.now === undefined ? NOW : d.now;
            const runner = openingConditionsRefusal(openingConditions({ pilot, pilotRefusal: pilotRefusalReason(pilot, RULE), ring0Hash: now })) === null;
            const item = openingItem(pilot, now);
            const server = item !== null && item.not_checked.length === 0 && item.conditions.length === 4 && item.conditions.every(({ met }) => met);
            const expected = states.every(({ met }) => met);
            if (runner !== expected || server !== expected) wrong.push({ states, runner, server });
            if (runner) opened++;
        }
        expect([wrong.slice(0, 3), opened]).toEqual([[], 1]);
        expect(openingConditionsRefusal(openingConditions({ pilotRefusal: null, ring0Hash: NOW }))).not.toBeNull();
    });

    test('비용은 점수를 매긴 케이스의 80% 이상을 양쪽 다 쟀을 때만 안다 — 79.9% 는 모르는 것이다', () => {
        const unmeasured = { ...measured, candidateTokens: 0, baselineLatencyMs: 0 };
        const cases = (total: number, known: number): Row[] => [
            ...Array.from({ length: total }, (_, i) => ({ key: `c${i}`, ...(i < known ? measured : unmeasured) })),
            // 안전 케이스와 한 짝도 재지 못한 케이스는 몫에 들지 않는다
            { key: 'safety', ...measured, taskType: 'safety' }, { key: 'not-run', ...measured, runs: 0 },
        ];
        const knows = (total: number, known: number) => (['Tokens', 'LatencyMs'] as const).map((kind) => hasMeasuredCost(cases(total, known), kind));
        expect([knows(1000, 799), knows(1000, 800)]).toEqual([[false, false], [true, true]]);
        for (let total = 0; total <= 40; total++) for (let known = 0; known <= total; known++) {
            // 나눗셈의 끝자리에 기대지 않고 정수로 센다
            const enough = total > 0 && known * 5 >= total * 4;
            expect([total, known, ...knows(total, known)]).toEqual([total, known, enough, enough]);
        }
    });
});
