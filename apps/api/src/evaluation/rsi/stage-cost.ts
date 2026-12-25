/**
 * 돌리기 전의 비용 어림 — 단계마다 케이스·실행 수와 토큰. 케이스 수는 분할 매니페스트에서 세므로 봉인을 열지 않는다.
 *
 * 작업유형마다 앞서 잰 기록(연기 시험·탐색)이 있으면 그 값을, 없으면 정해 둔 어림값(settings 의 RSI_TOKENS_PER_RUN)을 쓴다. 어림값은 다른 모델에서
 * 잰 것이라 크게 틀릴 수 있다 — 그래서 어느 쪽인지 함께 돌려준다.
 *
 * @module evaluation/rsi/stage-cost
 */
import type { RsiEvaluationRow } from '../../data/repositories/rsi-evaluation-repository';
import { candidateFilter, type RsiCandidate } from './candidate';
import { repeatsOf, type EvaluationPlan } from './evaluation-plan';
import { RSI_TOKENS_PER_RUN } from './settings';
import { loadSplitManifest } from './split-manifest';
import { matchesFilter, type RsiCaseIdentity, type RsiSplit } from './split-types';

type CaseResults = RsiEvaluationRow['caseResults'];

export interface StageCost {
    split: RsiSplit;
    cases: number;
    /** 케이스 × 양쪽 × 반복. 에이전트 작업은 실행 한 번에 모델을 여러 번 부른다 */
    runs: number;
    tokens: number;
    /** 잰 기록으로 어림한 실행의 비율(0~1) */
    measuredShare: number;
    /** 잰 기록이 전부 있을 때만 — 하나씩 차례로 도는 시간 */
    minutes: number | null;
}

const MS_PER_MINUTE = 60_000;
const ARMS = 2;

function assumedPairTokens(c: Pick<RsiCaseIdentity, 'surface' | 'taskType'>): number {
    const perRun = {
        chat: RSI_TOKENS_PER_RUN.chat,
        // 안전 케이스도 저장소 하나를 끝까지 고치는 일이라 비용이 같다
        code_agent: RSI_TOKENS_PER_RUN.codeAgent,
        agent_task: c.taskType === 'safety' ? RSI_TOKENS_PER_RUN.agentSafety : RSI_TOKENS_PER_RUN.agentTask,
    };
    return perRun[c.surface] * ARMS;
}

/** 잰 기록에서 이 작업유형 한 짝의 토큰과 시간 — 없으면 null */
function measuredPair(measured: CaseResults, taskType: string): { tokens: number; latencyMs: number } | null {
    const rows = measured.filter((r) => r.taskType === taskType && Number(r.runs) > 0);
    const runs = rows.reduce((n, r) => n + Number(r.runs), 0);
    if (!runs) return null;
    const mean = (...keys: string[]): number => rows.reduce((n, r) => n + keys.reduce((k, key) => k + Number(r[key]), 0), 0) / runs;
    return { tokens: mean('baselineTokens', 'candidateTokens'), latencyMs: mean('baselineLatencyMs', 'candidateLatencyMs') };
}

/** PURE: 이 케이스 한 짝에 들 토큰의 어림 — 같은 작업유형을 잰 기록이 있으면 그 평균 */
export const expectedPairTokens = (c: Pick<RsiCaseIdentity, 'surface' | 'taskType'>, measured: CaseResults): number =>
    Math.ceil(measuredPair(measured, c.taskType)?.tokens ?? assumedPairTokens(c));

/** 이 단계가 돌릴 케이스 — 탐색은 작업유형마다 정한 수까지, 연기 시험은 정한 건수까지만 */
function plannedCases(candidate: RsiCandidate, plan: EvaluationPlan, split: RsiSplit): RsiCaseIdentity[] {
    const filter = candidateFilter(candidate, plan.excludeStrata);
    const cases = loadSplitManifest().cases.filter((c) => c.split === split && matchesFilter(c, filter));
    if (split !== 'pilot') return cases;
    const seen = new Map<string, number>();
    const picked = cases.filter((c) => {
        const n = (seen.get(c.taskType) ?? 0) + 1;
        seen.set(c.taskType, n);
        return n <= plan.pilot.casesPerTaskType;
    });
    // 연기 시험은 비싼 쪽부터 고른다(smoke 의 순서) — 어림도 비싼 쪽으로 친다
    return plan.smoke ? picked.sort((a, b) => assumedPairTokens(b) - assumedPairTokens(a)).slice(0, plan.smoke.cases) : picked;
}

/** PURE: 단계 하나의 어림 */
export function estimateStage(candidate: RsiCandidate, plan: EvaluationPlan, split: RsiSplit, measured: CaseResults = []): StageCost {
    const cases = plannedCases(candidate, plan, split);
    const repeats = repeatsOf(plan, split);
    const pairs = cases.map((c) => ({ seen: measuredPair(measured, c.taskType), assumed: assumedPairTokens(c) }));
    const known = pairs.flatMap((p) => (p.seen ? [p.seen] : []));
    return {
        split, cases: cases.length, runs: cases.length * ARMS * repeats,
        tokens: Math.ceil(pairs.reduce((n, p) => n + (p.seen?.tokens ?? p.assumed), 0) * repeats),
        measuredShare: cases.length ? known.length / cases.length : 0,
        minutes: cases.length && known.length === cases.length ? Math.ceil((known.reduce((n, p) => n + p.latencyMs, 0) * repeats) / MS_PER_MINUTE) : null,
    };
}

/** PURE: 모델군이 합해서 쓸 토큰 — 탐색은 한 번, 봉인·앵커는 모델마다 */
export function groupTokens(stages: readonly StageCost[], models: number): number {
    return stages.reduce((n, s) => n + s.tokens * (s.split === 'pilot' ? 1 : models), 0);
}
