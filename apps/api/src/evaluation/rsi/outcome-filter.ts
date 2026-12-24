/**
 * 봉인 앞의 거르개 — 예측을 적고, 거를지 정한다. 탐색 통과·계보 횟수·예산을 모두 본 뒤, 봉인을 열기 직전에 돈다.
 *
 * 예측은 봉인을 열기 전에 적는다. 결과를 본 뒤에 적으면 맞았는지 잴 수 없다. 적지 못하면 봉인도 열지 않는다.
 *
 * @module evaluation/rsi/outcome-filter
 */
import type { MeasuredEffect, RsiPredictionRepository } from '../../data/repositories/rsi-prediction-repository';
import { candidateFilter } from './candidate';
import { combine, decide, fitPrior, forecastSealed, isTrusted, scorePredictions } from './outcome-prediction';
import type { OutcomeJudge } from './outcome-judge';
import { accuracySignal } from './signal';
import { loadSplitManifest } from './split-manifest';
import { matchesFilter } from './split-types';
import type { EvaluationDeps, EvaluationPlan } from './staged-evaluation';

/** 규칙을 고치면 올린다 — 앞선 판의 예측으로 새 판을 믿지 않는다 */
export const PREDICTOR = 'rule-v1';

type PredictionStore = Pick<RsiPredictionRepository, 'record' | 'listOutcomes' | 'listEffects'>;
type Gate = NonNullable<EvaluationDeps['beforeSealed']>;

/** 같은 루브릭이나 같은 부모에서 나온 다른 후보 — 봉인까지 쟀으면 봉인의 결과를 쓴다 */
function lineageEffects(effects: readonly MeasuredEffect[], plan: EvaluationPlan): MeasuredEffect[] {
    const related = effects.filter((e) => e.rubricId === plan.rubricId || (plan.parentVersion !== null && e.parentVersion === plan.parentVersion));
    const best = new Map<string | null, MeasuredEffect>();
    for (const e of related) if (e.split === 'sealed' || !best.has(e.contentKey)) best.set(e.contentKey, e);
    return [...best.values()];
}

/** 거르지 않으면 null, 거르면 이유 */
export function createOutcomeFilter(store: PredictionStore, opts: { override?: boolean; judge?: OutcomeJudge } = {}): Gate {
    return async ({ candidate, plan, protocolHash, pilot, runId, estimatedTokens, rerun }) => {
        const m = pilot.metrics;
        if (!m) throw new Error('탐색 결과가 없어 예측할 수 없다');
        const [effects, outcomes] = await Promise.all([store.listEffects(plan.surfaces), store.listOutcomes(plan.surfaces)]);
        const others = effects.filter((e) => e.contentKey !== plan.contentKey);
        const lineage = lineageEffects(others, plan);
        const prior = fitPrior(others.filter((e) => e.split === 'pilot'), lineage);
        const filter = candidateFilter(candidate, plan.excludeStrata);
        const pilotPairs = pilot.caseResults.filter((c) => c.taskType !== 'safety').reduce((n, c) => n + Number(c.runs), 0);
        const sealedPairs = loadSplitManifest().cases.filter((c) => c.split === 'sealed' && c.taskType !== 'safety' && matchesFilter(c, filter)).length * plan.holdout.repeats;
        const rule = forecastSealed({ pilot: m, prior, pilotPairs, sealedPairs });
        const judged = await opts.judge?.({
            surfaces: candidate.surfaces, instruction: candidate.instruction, pilot: { fixed: m.fixCount, broken: m.breakCount, unchanged: m.unchangedCount, meanDiff: m.meanDiff },
        }) ?? null;
        const probability = combine(rule, judged);
        const trusted = isTrusted(scorePredictions(outcomes.filter((o) => o.predictor === PREDICTOR), (o) => o.probability));
        const { decision, reason } = decide({ probability, candidateHash: plan.candidateHash, trusted, override: opts.override === true || rerun });
        await store.record({
            runId, candidateId: candidate.id, candidateHash: plan.candidateHash, protocolHash, surfaces: plan.surfaces, predictor: PREDICTOR,
            features: {
                pilotEffect: m.meanDiff, pilotSignal: Math.min(accuracySignal(m), Number.MAX_SAFE_INTEGER), pilotPairs, sealedPairs,
                priorMean: prior.mean, priorSd: prior.sd, priorCandidates: prior.candidates, lineageCandidates: lineage.length, instructionChars: candidate.instruction.length,
            },
            ruleProbability: rule, judgeProbability: judged, probability, decision, reason, estimatedTokens,
        });
        return decision === 'skip' ? reason : null;
    };
}
