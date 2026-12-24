/** 봉인 결과 예측 — 규칙이 상식대로 움직이는지, 예측이 맞은 정도를 옳게 세는지, 언제부터 무엇을 거르는지. */
import type { PredictionDecision, PredictionOutcome } from '../../../data/repositories/rsi-prediction-repository';
import { combine, decide, fitPrior, forecastSealed, isTrusted, normalCdf, scorePredictions } from '../outcome-prediction';
import { predictorName } from '../outcome-filter';
import { renderPredictions } from '../run-rsi-predictions';
import { RSI_PREDICTION } from '../settings';

/** 표준오차가 se 인 효과 */
const effect = (meanDiff: number, se = 0.08) => ({ meanDiff, ciLow: meanDiff - 1.96 * se, ciHigh: meanDiff + 1.96 * se });
const repeat = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);
const base = { prior: fitPrior([]), pilotPairs: 24, sealedPairs: 132 };

test('정규분포 어림이 표의 값과 맞는다', () => {
    for (const [z, p] of [[0, 0.5], [1, 0.841345], [1.96, 0.975002], [-1.96, 0.024998], [-3, 0.00135], [8, 1]]) expect(normalCdf(z)).toBeCloseTo(p, 5);
});

describe('규칙의 예측', () => {
    test('탐색에서 더 나아졌을수록, 흔들림이 작을수록, 봉인이 클수록 높다', () => {
        const p = (over: Partial<Parameters<typeof forecastSealed>[0]>): number => forecastSealed({ ...base, pilot: effect(0.15), ...over });
        expect(p({ pilot: effect(0.3) })).toBeGreaterThan(p({}));
        expect(p({ pilot: effect(0.15, 0.04) })).toBeGreaterThan(p({ pilot: effect(0.15, 0.12) }));
        expect(p({ sealedPairs: 400 })).toBeGreaterThan(p({}));
        expect(p({ pilot: effect(0) })).toBeLessThan(0.3);
        expect(p({ pilot: effect(0.4, 0.03) })).toBeGreaterThan(0.95);
    });

    test('앞선 후보들이 모두 효과가 없었으면 같은 탐색 결과도 덜 믿고, 같은 뿌리의 후보가 거듭 실패했으면 더 낮춘다', () => {
        const p = (prior: ReturnType<typeof fitPrior>): number => forecastSealed({ ...base, pilot: effect(0.15), prior });
        const useless = repeat(40, effect(0));
        const fromUseless = p(fitPrior(useless));
        expect(fromUseless).toBeLessThan(p(fitPrior([])) / 2);
        expect(p(fitPrior([], repeat(3, effect(-0.1))))).toBeLessThan(p(fitPrior([])));
        expect(fitPrior(useless)).toMatchObject({ mean: 0, candidates: 40 });
        // 흔들림만으로 설명되는 흩어짐은 후보끼리의 차이로 치지 않는다
        expect(fitPrior([...repeat(20, effect(0.05)), ...repeat(20, effect(-0.05))]).sd).toBeLessThan(0.06);
        expect(fitPrior([...repeat(20, effect(0.3)), ...repeat(20, effect(-0.3))]).sd).toBeGreaterThan(0.2);
    });

    test('잴 케이스가 없으면 던지고, 흔들림이 0 이어도 0·1 로 단언하지 않는다', () => {
        expect(() => forecastSealed({ ...base, sealedPairs: 0, pilot: effect(0.1) })).toThrow(/케이스가 없다/);
        const certain = forecastSealed({ ...base, pilot: effect(0.05, 0) });
        expect(certain).toBeGreaterThan(0.5);
        expect(certain).toBeLessThan(1);
    });

    test('LLM 판정은 섞이되 규칙을 뒤집지 못하고, 없으면 규칙 그대로다', () => {
        expect(combine(0.4, null)).toBe(0.4);
        expect(combine(0.4, 0.9)).toBeGreaterThan(0.4);
        expect(combine(0.4, 0.9)).toBeLessThan(0.65);
        expect(combine(0.9, 0)).toBeGreaterThan(0.5);
    });
});

const outcome = (probability: number, sealedVerdict: PredictionOutcome['sealedVerdict'], decision: PredictionDecision = 'evaluate', over: Partial<PredictionOutcome> = {}): PredictionOutcome => ({
    runId: 'r', candidateId: 'c', candidateHash: `h${Math.random()}`, protocolHash: 'p', surfaces: ['chat'], predictor: 'rule-v1', features: {}, ruleProbability: probability, judgeProbability: null, probability,
    decision, reason: '', estimatedTokens: 1_000, sealedVerdict, ...over,
});
const score = (rows: PredictionOutcome[]) => scorePredictions(rows, (r) => r.probability);

describe('예측 대 실제', () => {
    test('확률과 결과의 차이를 세고, 늘 평균만 말하는 것과 견준다', () => {
        expect(score([outcome(1, 'improved'), outcome(0, 'no-change')])).toMatchObject({ outcomes: 2, baseRate: 0.5, brier: 0, skill: 1 });
        expect(score([outcome(0.5, 'improved'), outcome(0.5, 'regressed')])).toMatchObject({ brier: 0.25, skill: 0 });
        expect(score([outcome(0, 'improved'), outcome(1, 'no-change')])?.skill).toBe(-3);
        expect(score([outcome(0.1, 'improved'), outcome(0.1, 'no-change'), outcome(0.9, 'improved')])).toMatchObject({ kept: { improved: 1, notImproved: 0 }, dropped: { improved: 1, notImproved: 1 }, missRate: 0.5 });
    });

    test('결과가 없는 것과 사람이 골라 연 것은 빼고, 확인용 표본은 걸러진 후보의 몫까지 센다', () => {
        expect(score([outcome(0.1, null, 'skip'), outcome(0.1, 'improved', 'override')])).toBeNull();
        const s = score([outcome(0.1, 'improved', 'audit'), ...repeat(5, outcome(0.1, 'no-change'))]);
        expect(s).toMatchObject({ outcomes: 6, missRate: 0.5 });
    });
});

describe('거를까', () => {
    const enough = RSI_PREDICTION.minLowOutcomes;
    test.each([
        ['기록이 없음', [], false], ['가망 없다고 본 후보의 결과가 모자람', repeat(enough - 1, outcome(0.1, 'no-change')), false], ['충분하고 모두 맞음', repeat(enough, outcome(0.1, 'no-change')), true],
        ['가망 없다고 본 후보가 자주 성공함', [...repeat(enough, outcome(0.1, 'no-change')), ...repeat(3, outcome(0.1, 'improved'))], false],
        ['높게 본 후보의 결과만 많음', repeat(50, outcome(0.6, 'improved')), false],
    ])('%s', (_n, rows, expected) => {
        expect(isTrusted(score(rows))).toBe(expected);
    });

    const ask = (over: Partial<Parameters<typeof decide>[0]> = {}) => decide({ probability: 0.05, candidateHash: 'h', trusted: true, override: false, ...over }).decision;
    test('확률이 높거나 아직 믿을 수 없으면 거르지 않고, 사람이 정하면 연다', () => {
        const dropped = Array.from({ length: 50 }, (_, i) => `h${i}`).find((h) => ask({ candidateHash: h }) === 'skip')!;
        expect(ask({ candidateHash: dropped, probability: 0.5 })).toBe('evaluate');
        expect(ask({ candidateHash: dropped, trusted: false })).toBe('evaluate');
        expect(ask({ candidateHash: dropped, override: true })).toBe('override');
        expect(decide({ probability: 0.05, candidateHash: dropped, trusted: true, override: false }).reason).toMatch(/거부가 아니라/);
    });

    test('걸렀을 후보의 일부는 그래도 평가하고, 같은 후보에는 늘 같은 답을 낸다', () => {
        const decisions = Array.from({ length: 1_000 }, (_, i) => ask({ candidateHash: `h${i}` }));
        const audited = decisions.filter((d) => d === 'audit').length / decisions.length;
        expect(Math.abs(audited - RSI_PREDICTION.auditRatio)).toBeLessThan(0.05);
        expect(Array.from({ length: 1_000 }, (_, i) => ask({ candidateHash: `h${i}` }))).toEqual(decisions);
    });
});

test('리포트 — 걸러진 후보를 거부라고 하지 않고, 나중에 연 후보의 토큰은 아낀 것으로 세지 않는다', () => {
    const cost = { tokens: { pilot: 1_000, sealed: 8_000, anchor: 1_000 }, candidates: { pilot: 10, sealed: 4, ready: 2 } };
    const rows = [
        outcome(0.1, null, 'skip', { candidateHash: 'x' }), outcome(0.1, null, 'skip', { candidateHash: 'y' }), outcome(0.1, 'improved', 'override', { candidateHash: 'y' }),
        outcome(0.6, 'improved', 'evaluate', { judgeProbability: 0.7, predictor: predictorName('j1') }), outcome(0.3, 'no-change', 'evaluate', { predictor: 'rule-v0' }),
    ];
    const text = renderPredictions(rows, cost).join('\n');
    expect(text).toContain('예측한 후보 4개 — 봉인을 연 것 3개, 평가 안 함 1개(거부가 아니다)');
    expect(text).toContain('걸러서 아낀 어림 1,000');
    expect(text).toContain('게이트에 올릴 수 있음 2 · 하나에 5,000 토큰');
    // 믿을 만한지는 예측하는 방법마다 따로 본다. 옛 규칙의 기록은 보이지 않는다
    expect(text.match(/^\[.*?\]/gm)).toEqual(['[chat · rule-v1]', `[chat · ${predictorName('j1')}]`]);
    expect(text).toMatch(/LLM 판정만: 결과 1건/);
    expect(renderPredictions([], { ...cost, candidates: { pilot: 0, sealed: 0, ready: 0 } }).join('\n')).toContain('아직 셀 수 없음');
});
