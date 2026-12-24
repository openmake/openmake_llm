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
import { assertPlan, isSmokeRow, planHash, type EvaluationPlan } from './evaluation-plan';
import { runOwner, withRunLock } from './evaluation-resume';
import { derivedSeed, TokenBudget } from './paired-runner';
import { loadPilotCases } from './pilot-cases';
import { RSI_SMOKE } from './settings';
import { hasMeasured, runStage, type EvaluationReport, type StageDeps, type StageResult } from './staged-evaluation';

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

/** 계획의 시드와 상관없이 늘 같은 케이스를 고른다 — 시드를 바꿔 가며 탐색 케이스를 몇 건씩 다 보는 길이 되지 않게 */
const SAMPLE_SEED = 0;

/** 끊긴 연기 시험을 끝난 것으로 닫고, 이 후보에 남은 토큰을 돌려준다. 횟수나 토큰이 상한에 닿았으면 던진다 */
async function openSmoke(plan: EvaluationPlan, store: StageDeps['store']): Promise<TokenBudget> {
    const before = (await store.listByCandidate(plan.candidateHash)).filter(isSmokeRow);
    for (const row of before.filter((r) => r.status === 'running')) {
        const pairs = row.caseResults.reduce((n, c) => n + String(c.pairs ?? '').length, 0);
        const runs = row.caseResults.reduce((n, c) => n + Number(c.runs), 0);
        await store.finish(row.runId, row.split, {
            status: 'invalid', statusReason: '도중에 강제로 끝났다', plannedCases: row.caseResults.length, comparedCases: row.caseResults.filter((c) => Number(c.runs) > 0).length,
            excludedPairs: pairs - runs, spentTokens: row.spentTokens, metrics: null, caseResults: row.caseResults,
        });
    }
    // 하나도 재지 못한 것은 배관이 막힌 것이라 횟수로 세지 않는다 — 고친 뒤 다시 볼 수 있어야 한다
    const ran = before.filter(hasMeasured).length;
    if (ran >= RSI_SMOKE.maxRuns) throw new Error(`이 후보의 연기 시험을 이미 ${ran}번 했다(상한 ${RSI_SMOKE.maxRuns}번) — 배관을 보는 데는 충분하다. 다음은 --stage pilot 이다`);
    const left = RSI_SMOKE.totalBudgetTokens - before.reduce((n, r) => n + r.spentTokens, 0);
    if (left <= 0) throw new Error(`이 후보의 연기 시험에 쓸 수 있는 토큰(${RSI_SMOKE.totalBudgetTokens.toLocaleString('en-US')})을 다 썼다`);
    return new TokenBudget(Math.min(plan.budgetTokens, left));
}

/** stoppedBecause 가 null 이면 배관이 멀쩡하다. 끊긴 연기 시험은 잇지 않고 다시 돌린다 — 몇 건뿐이다 */
export async function runSmoke(candidate: RsiCandidate, plan: EvaluationPlan, deps: StageDeps): Promise<EvaluationReport> {
    assertPlan(candidate, plan);
    const { smoke } = plan;
    if (!smoke) throw new Error('연기 시험으로 만든 계획이 아니다');
    return withRunLock(deps, runOwner(plan), async (lock) => {
        const filter = candidateFilter(candidate, plan.excludeStrata);
        const stage = await runStage('pilot', candidate, plan, await openSmoke(plan, deps.store), deps, async () =>
            sampleSmokeCases(deps.virtualCases?.('pilot', filter) ?? loadPilotCases(filter), smoke.cases, SAMPLE_SEED), { lock });
        return { protocolHash: planHash(plan), guidance: plan.guidance, stages: [stage], stoppedBecause: smokeFailure(stage) };
    });
}
