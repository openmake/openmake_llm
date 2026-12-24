/**
 * 봉인 결과 예측 — 탐색을 통과한 후보가 봉인에서 향상으로 나올 확률을 봉인을 열기 전에 어림하고, 예측이 맞았는지 센다. PURE.
 *
 * 봉인 평가는 탐색의 몇 배 비싸고 케이스도 닳는다. 가망이 거의 없는 후보를 미리 가리면 둘 다 아낀다. 다만 예측은 틀린다. 그래서
 *  · 예측은 게이트를 대신하지 않는다. 걸러진 후보는 "평가 안 함" 으로 남을 뿐 거부가 아니고, 사람이 그래도 평가할 수 있다.
 *  · 스스로 맞는다는 것을 보이기 전에는 아무것도 거르지 않는다(trusted). 그때까지는 예측만 적는다.
 *  · 걸렀을 후보 가운데 일부는 그래도 평가한다(audit). 걸러진 것의 결과를 모르면 예측이 맞는지 잴 수 없다.
 *
 * 규칙은 두 단계다. 지금까지 잰 후보들의 탐색 결과로 "후보의 진짜 효과가 보통 얼마나 되고 얼마나 흩어지나" 를 정하고, 이 후보의 탐색 결과를
 * 그 흔들림만큼만 믿어 효과를 다시 어림한다. 그 효과가 봉인 케이스 수에서 95% 구간을 넘길 확률이 예측이다.
 *
 * @module evaluation/rsi/outcome-prediction
 */
import type { RsiEvaluationMetrics } from '../../data/repositories/rsi-evaluation-repository';
import type { PredictionDecision, PredictionOutcome } from '../../data/repositories/rsi-prediction-repository';
import { derivedSeed } from './paired-runner';
import { RSI_PREDICTION } from './settings';

const CI_WIDTH_IN_SE = 2 * 1.96;
const IMPROVED_Z = 1.96;
const SEED_RANGE = 2 ** 32;

type Effect = Pick<RsiEvaluationMetrics, 'meanDiff' | 'ciLow' | 'ciHigh'>;
const variance = (m: Effect): number => ((m.ciHigh - m.ciLow) / CI_WIDTH_IN_SE) ** 2;

/** 표준정규 누적분포 — Zelen·Severo 근사(오차 7.5e-8 이하) */
export function normalCdf(z: number): number {
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const tail = Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI) * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z >= 0 ? 1 - tail : tail;
}

/** 후보의 진짜 효과가 보통 어떤가 */
export interface EffectPrior { mean: number; sd: number; candidates: number }

/**
 * 같은 표면의 후보들이 남긴 탐색 결과에서 — 탐색은 모든 후보가 거치므로 잘된 것만 골라 보는 치우침이 없다. 기록이 적을 때는 기본값 쪽으로 당긴다.
 * lineage 는 같은 루브릭·부모에서 나온 앞선 후보의 결과다. 같은 뿌리의 후보가 거듭 실패했으면 기대를 낮춘다.
 */
export function fitPrior(pilots: readonly Effect[], lineage: readonly Effect[] = []): EffectPrior {
    const { priorSd, priorWeight, lineageWeight, minSd } = RSI_PREDICTION;
    const n = pilots.length;
    const overall = pilots.reduce((s, m) => s + m.meanDiff, 0) / (n + priorWeight);
    // 흩어짐에서 잰 흔들림을 뺀 나머지가 후보끼리의 진짜 차이다
    const spread = pilots.reduce((s, m) => s + (m.meanDiff - overall) ** 2 - variance(m), 0);
    const sd = Math.sqrt(Math.max(minSd ** 2, (priorWeight * priorSd ** 2 + spread) / (n + priorWeight)));
    const mean = (lineageWeight * overall + lineage.reduce((s, m) => s + m.meanDiff, 0)) / (lineageWeight + lineage.length);
    return { mean, sd, candidates: n };
}

export interface SealedForecastInput {
    pilot: Effect;
    prior: EffectPrior;
    /** 탐색과 봉인에서 재는 짝의 수(안전 케이스 제외 케이스 수 × 반복) */
    pilotPairs: number;
    sealedPairs: number;
}

/** 규칙의 예측 — 봉인에서 95% 구간의 아래쪽이 0 을 넘을 확률 */
export function forecastSealed({ pilot, prior, pilotPairs, sealedPairs }: SealedForecastInput): number {
    if (pilotPairs <= 0 || sealedPairs <= 0) throw new Error('탐색이나 봉인에서 잴 케이스가 없다');
    const floor = RSI_PREDICTION.minSd ** 2;
    const pilotVar = Math.max(variance(pilot), floor);
    const priorVar = prior.sd ** 2;
    const posteriorVar = 1 / (1 / pilotVar + 1 / priorVar);
    const effect = posteriorVar * (pilot.meanDiff / pilotVar + prior.mean / priorVar);
    const sealedVar = pilotVar * pilotPairs / sealedPairs;
    return normalCdf((effect - IMPROVED_Z * Math.sqrt(sealedVar)) / Math.sqrt(posteriorVar + sealedVar));
}

const logit = (p: number): number => {
    const q = Math.min(1 - RSI_PREDICTION.clamp, Math.max(RSI_PREDICTION.clamp, p));
    return Math.log(q / (1 - q));
};

/** 규칙과 LLM 판정을 합친 확률 — 판정이 없으면 규칙 그대로다 */
export function combine(rule: number, judge: number | null): number {
    if (judge === null) return rule;
    const w = RSI_PREDICTION.judgeWeight;
    return 1 / (1 + Math.exp(-((1 - w) * logit(rule) + w * logit(judge))));
}

export interface PredictionScore {
    /** 결과가 나온 예측의 수(사람이 거름을 무시하고 연 것은 뺀다 — 사람이 고른 후보라 치우친다) */
    outcomes: number;
    /** 봉인에서 향상으로 나온 비율 */
    baseRate: number;
    /** 예측 확률과 결과의 평균 제곱 차이 — 작을수록 좋다 */
    brier: number;
    /** 늘 baseRate 라고 말하는 것보다 얼마나 나은가(1 이면 완벽, 0 이하면 쓸모없음) */
    skill: number;
    /** 문턱으로 갈랐을 때 */
    kept: { improved: number; notImproved: number };
    dropped: { improved: number; notImproved: number };
    /** 문턱 아래 후보 가운데 실제로는 향상으로 나온 비율 — 거르면 놓치는 비율이다. 문턱 아래가 없으면 0 */
    missRate: number;
}

type Scored = Pick<PredictionOutcome, 'decision' | 'sealedVerdict'>;

/** 예측 대 실제 — audit 로 본 것은 같은 처지의 걸러진 후보들을 대신하므로 그만큼 무겁게 센다 */
export function scorePredictions<T extends Scored>(rows: readonly T[], probability: (row: T) => number | null): PredictionScore | null {
    const scored = rows.flatMap((r) => {
        const p = probability(r);
        if (p === null || r.sealedVerdict === null || r.decision === 'override') return [];
        return [{ p, hit: Number(r.sealedVerdict === 'improved'), w: r.decision === 'audit' ? 1 / RSI_PREDICTION.auditRatio : 1 }];
    });
    if (!scored.length) return null;
    const total = scored.reduce((s, x) => s + x.w, 0);
    const mean = (f: (x: (typeof scored)[number]) => number): number => scored.reduce((s, x) => s + x.w * f(x), 0) / total;
    const baseRate = mean((x) => x.hit);
    const brier = mean((x) => (x.p - x.hit) ** 2);
    const reference = baseRate * (1 - baseRate);
    const low = scored.filter((x) => x.p < RSI_PREDICTION.skipBelow);
    const lowWeight = low.reduce((s, x) => s + x.w, 0);
    const count = (kept: boolean, hit: number): number => scored.filter((x) => (x.p >= RSI_PREDICTION.skipBelow) === kept && x.hit === hit).length;
    return {
        outcomes: scored.length, baseRate, brier, skill: reference > 0 ? 1 - brier / reference : 0,
        kept: { improved: count(true, 1), notImproved: count(true, 0) }, dropped: { improved: count(false, 1), notImproved: count(false, 0) },
        missRate: lowWeight ? low.reduce((s, x) => s + x.w * x.hit, 0) / lowWeight : 0,
    };
}

/**
 * 이 예측으로 걸러도 되나 — 가망 없다고 본 후보를 충분히 평가해 봤고, 그 가운데 향상으로 나온 것이 드물다. skill 로 정하지 않는다:
 * 후보가 거의 다 실패하는 때에는 "늘 실패" 라고만 해도 잘 맞아 skill 이 0 아래로 내려가는데, 걸러서 가장 많이 아끼는 때가 바로 그때다.
 */
export const isTrusted = (s: PredictionScore | null): boolean =>
    s !== null && s.dropped.improved + s.dropped.notImproved >= RSI_PREDICTION.minLowOutcomes && s.missRate <= RSI_PREDICTION.maxMissRate;

export interface FilterDecision { decision: PredictionDecision; reason: string }

/** 봉인을 열까 — 같은 후보에는 늘 같은 답을 낸다(확인용 표본도 해시로 고른다) */
export function decide(p: { probability: number; candidateHash: string; trusted: boolean; override: boolean }): FilterDecision {
    const percent = `${(p.probability * 100).toFixed(0)}%`;
    const limit = `${RSI_PREDICTION.skipBelow * 100}%`;
    if (p.probability >= RSI_PREDICTION.skipBelow) return { decision: 'evaluate', reason: `봉인에서 향상으로 나올 확률 ${percent}` };
    if (!p.trusted) return { decision: 'evaluate', reason: `확률 ${percent} 로 낮지만, 예측이 맞는다는 기록이 아직 없어 거르지 않는다` };
    if (derivedSeed(0, 'prediction-audit', p.candidateHash) / SEED_RANGE < RSI_PREDICTION.auditRatio) return { decision: 'audit', reason: `확률 ${percent} 로 낮지만, 예측이 맞는지 보려고 고른 표본이다` };
    if (p.override) return { decision: 'override', reason: `확률 ${percent} 로 낮지만 사람이 평가하기로 했다` };
    return { decision: 'skip', reason: `봉인에서 향상으로 나올 확률이 ${percent} 로 낮다(기준 ${limit}). 거부가 아니라 평가하지 않은 것이다` };
}
