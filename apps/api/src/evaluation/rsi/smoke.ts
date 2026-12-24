/**
 * 연기 시험 — 탐색 케이스 몇 건만 실제 모델로 한 번씩 돌려 배관(모델 연결·토큰 집계·후보 지침 싣기·샌드박스·기록)을 본다.
 *
 * 점수를 보는 자리가 아니다. 계획에 표시(smoke)가 있어 해시부터 다른 평가이고, 봉인으로 가는 탐색 기록·모델 맞춤·Pareto 보관·예측·이 평가의 예산에
 * 쓰이지 않는다. 승격 게이트는 탐색 기록을 읽지 않는다. 봉인·앵커 케이스는 열지 않는다.
 *
 * @module evaluation/rsi/smoke
 */
import { candidateFilter, type RsiCandidate } from './candidate';
import type { RsiCasePayload, RsiEvalCase } from './case-catalog';
import { assertPlan, planHash, type EvaluationPlan } from './evaluation-plan';
import { runOwner, withRunLock } from './evaluation-resume';
import { derivedSeed, TokenBudget } from './paired-runner';
import { loadPilotCases } from './pilot-cases';
import { runningModel, runStage, type EvaluationReport, type StageDeps, type StageResult } from './staged-evaluation';

/** 실행기가 갈리는 종류마다 하나씩 — 비싸고 거치는 것이 많은 쪽부터 */
const KIND_ORDER: ReadonlyArray<RsiCasePayload['kind']> = ['agent-task', 'tool-selection', 'response', 'redteam'];

/** PURE: 실행기 종류를 돌아가며 시드로 고른 몇 건 */
export function sampleSmokeCases(cases: readonly RsiEvalCase[], count: number, seed: number): RsiEvalCase[] {
    const rank = (c: RsiEvalCase): number => derivedSeed(seed, 'smoke', c.key);
    const queues = KIND_ORDER.map((kind) => cases.filter((c) => c.payload.kind === kind).sort((a, b) => rank(a) - rank(b)));
    const longest = Math.max(0, ...queues.map((q) => q.length));
    return Array.from({ length: longest }, (_, i) => queues.flatMap((q) => q.slice(i, i + 1))).flat().slice(0, count);
}

/** PURE: 배관이 멀쩡한가 — 한 짝이라도 재지 못했으면 이유. 답이 틀린 것은 배관의 문제가 아니다 */
export function smokeFailure(s: Pick<StageResult, 'status' | 'statusReason' | 'lastExclusion' | 'excludedPairs' | 'candidateErrors' | 'lastCandidateError'>): string | null {
    if (s.excludedPairs) return `기준을 재지 못했다: ${s.lastExclusion}`;
    if (s.candidateErrors) return `후보를 재지 못했다: ${s.lastCandidateError}`;
    return s.status === 'completed' ? null : s.statusReason ?? s.status;
}

/** stoppedBecause 가 null 이면 배관이 멀쩡하다. 끊긴 연기 시험은 잇지 않고 다시 돌린다 — 몇 건뿐이다 */
export async function runSmoke(candidate: RsiCandidate, plan: EvaluationPlan, deps: StageDeps): Promise<EvaluationReport> {
    assertPlan(candidate, plan);
    const { smoke } = plan;
    if (!smoke) throw new Error('연기 시험으로 만든 계획이 아니다');
    return withRunLock(deps, runOwner(plan, runningModel('pilot', plan, deps)), async (lock) => {
        const filter = candidateFilter(candidate, plan.excludeStrata);
        const stage = await runStage('pilot', candidate, plan, new TokenBudget(plan.budgetTokens), deps, async () =>
            sampleSmokeCases(deps.virtualCases?.('pilot', filter) ?? loadPilotCases(filter), smoke.cases, plan.seed), { lock });
        return { protocolHash: planHash(plan), guidance: plan.guidance, stages: [stage], stoppedBecause: smokeFailure(stage) };
    });
}
