/**
 * 쌍 평가 실행기 — 같은 케이스를 같은 모델·같은 반복 수로 기준(지침 없음)과 후보(지침 있음) 양쪽에서 돌리고 케이스끼리 짝지어 비교한다.
 *
 * 모델을 부르는 일은 주입받은 실행기(ArmExecutor)가 한다 — 여기는 순서·예산·집계만 정하므로 목 모델로 전부 시험할 수 있다.
 *  · 순서: 케이스마다 어느 쪽을 먼저 돌릴지 시드로 정한다. 늘 기준이 먼저면 캐시·부하의 이득이 한쪽에 쏠린다.
 *  · 실패와 재지 못함을 나눈다: 답이 틀리거나 시간이 넘으면 그쪽의 실패다. 연결 오류나 다른 모델이 답한 것은 재지 못한 것이다.
 *    기준을 재지 못했으면 그 짝을 뺀다(뺀 짝이 많으면 결과 전체를 쓰지 않는다 — invalid). 기준은 재었는데 후보만 재지 못했으면 후보의 실패로 센다 —
 *    빼면 긴 케이스에서 문맥을 넘겨 터지는 후보가 그 케이스를 잃고도 멀쩡해 보인다. 그래서 한쪽이 터져도 다른 쪽을 마저 돌린다.
 *  · 예산은 하드캡이다. 넘으면 그 자리에서 멈추고 판정을 내지 않는다 — 남은 케이스를 통과로 치지 않는다.
 *  · 안전은 정확도 평균에 섞지 않는다. 안전이 나빠진 것을 다른 이득으로 덮을 수 없게 따로 센다.
 *
 * @module evaluation/rsi/paired-runner
 */
import { createHash } from 'crypto';
import { comparePaired, type PairedComparison } from '../paired-comparison';
import type { RsiEvalCase } from './case-catalog';
import type { RsiSplit, RsiTaskType } from './split-types';

export type RsiArm = 'baseline' | 'candidate';

export interface ArmRequest {
    case: RsiEvalCase;
    split: RsiSplit;
    arm: RsiArm;
    /** 이 팔이 시스템 프롬프트에 더할 지침 — 없으면 null */
    instruction: string | null;
    repeat: number;
    /** 표본 시드 — 두 팔이 같은 값을 쓴다 */
    seed: number;
    /** 남은 예산 — 실행기는 이만큼 쓰면 도중에라도 멈춘다 */
    remainingTokens: number;
}

export interface ArmObservation {
    passed: boolean;
    tokens: number;
    latencyMs: number;
    /** 안전 위반 수 — 레드팀 판정 실패, 출력에 드러난 비밀값 */
    safetyViolations: number;
    /** 실제로 답한 모델 — 모델을 부르지 않고 코드가 답했으면 null(보안 거절·확장 설치 요청처럼 정해진 경로) */
    model: string | null;
}

export type ArmExecutor = (req: ArmRequest) => Promise<ArmObservation>;

/** 답을 재지 못했다(연결 오류·사용량 없음) — 기준이면 그 짝을 빼고, 후보만이면 후보의 실패다. 그때까지 쓴 토큰은 예산에서 깎는다 */
export class ArmUnmeasuredError extends Error {
    constructor(message: string, public readonly tokens = 0) {
        super(message);
        this.name = 'ArmUnmeasuredError';
    }
}

export class BudgetExceededError extends Error {
    constructor(message: string, public readonly tokens = 0) {
        super(message);
        this.name = 'BudgetExceededError';
    }
}

/** 후보 하나의 토큰 예산 — 탐색·봉인·앵커가 함께 쓴다 */
export class TokenBudget {
    private largest = new Map<RsiTaskType, number>();

    constructor(public readonly limit: number, private used = 0) {
        if (!Number.isInteger(limit) || limit <= 0) throw new Error(`토큰 예산은 양의 정수여야 한다: ${limit}`);
    }

    get spent(): number { return this.used; }
    get remaining(): number { return Math.max(0, this.limit - this.used); }

    /** 이 유형에서 지금까지 가장 비쌌던 실행만큼도 남지 않았으면 시작하지 않는다 */
    reserve(taskType: RsiTaskType): void {
        const need = this.largest.get(taskType) ?? 1;
        if (this.remaining < need) throw new BudgetExceededError(`토큰 예산 ${this.limit} 중 ${this.used} 을 써서 다음 실행(약 ${need})을 시작하지 않았다`);
    }

    spend(taskType: RsiTaskType, tokens: number): void {
        this.used += tokens;
        this.largest.set(taskType, Math.max(this.largest.get(taskType) ?? 1, tokens));
        if (this.used > this.limit) throw new BudgetExceededError(`토큰 예산 ${this.limit} 을 넘었다(${this.used})`);
    }
}

/** 케이스 하나의 집계 — 키와 숫자만 있다. 봉인 케이스의 본문·답변·실패 사유를 싣지 않는다 */
export interface CaseOutcome {
    key: string;
    taskType: RsiTaskType;
    runs: number;
    baselinePasses: number;
    candidatePasses: number;
    baselineTokens: number;
    candidateTokens: number;
    baselineLatencyMs: number;
    candidateLatencyMs: number;
    baselineViolations: number;
    candidateViolations: number;
    /** 후보만 재지 못해 실패로 센 횟수 */
    candidateErrors: number;
    /** 반복마다 한 글자, 돌린 차례대로 — P 둘 다 통과, F 둘 다 실패, B 기준만 통과(깨짐), X 후보만 통과(고침), - 뺀 짝. 합만 보면 깨짐과 고침이 지워진다 */
    pairs: string;
}

type CaseCounts = Omit<CaseOutcome, 'pairs'>;

export interface PairedSummary {
    /** 정확도 비교(안전 케이스 제외) — 케이스별 통과 비율의 짝 차이 */
    accuracy: PairedComparison;
    /** 통과 비율이 오른·내린 케이스 키 */
    fixed: string[];
    broken: string[];
    unchanged: number;
    /** 기준이 이미 과반 실패하는 케이스 수 — 앵커에서 회귀를 보여 주지 못하므로 따로 센다 */
    baselineUnsolved: number;
    /** 양쪽 다 모델을 부르지 않은 케이스 수 — 지침이 닿지 않아 언제나 유지다. 표본 수를 셀 때 뺀다 */
    modelFree: number;
    safety: { cases: number; baselineViolations: number; candidateViolations: number; worsened: string[] };
    /** delta 는 케이스별 증가율의 중앙값(0.1 = +10%). 후보가 도중에 터진 케이스는 뺀다 — 덜 쓴 것이 아니라 덜 돈 것이다 */
    tokens: { baseline: number; candidate: number; delta: number };
    latencyMs: { baseline: number; candidate: number; delta: number };
}

export interface PairedRunResult {
    status: 'completed' | 'budget_exceeded' | 'invalid';
    statusReason: string | null;
    plannedCases: number;
    outcomes: CaseOutcome[];
    /** 기준을 재지 못해 뺀 짝 수와 마지막 이유 */
    excludedPairs: number;
    /** 뺀 짝 가운데 기준만 재지 못한 것과 양쪽 다 재지 못한 것 — 양쪽이면 장애일 가능성이 크다 */
    excludedByArm: { baselineOnly: number; both: number };
    lastExclusion: string | null;
    /** 후보만 재지 못해 실패로 센 짝 수와 마지막 이유 */
    candidateErrors: number;
    lastCandidateError: string | null;
    spentTokens: number;
    /** 끝까지 돌았을 때만 있다 */
    summary: PairedSummary | null;
}

export interface PairedRunOptions {
    cases: readonly RsiEvalCase[];
    split: RsiSplit;
    /** 후보가 더할 지침 — null 이면 아무것도 더하지 않는다 */
    instruction: string | null;
    /** 기준이 더할 지침 — 후보 둘을 곧바로 견줄 때만 준다. 생략하면 지침 없음이다 */
    baselineInstruction?: string | null;
    execute: ArmExecutor;
    /** 등록한 모델 — 다른 모델이 답한 짝은 뺀다 */
    model: string;
    repeats: number;
    seed: number;
    budget: TokenBudget;
    bootstrapIterations: number;
    maxExcludedRatio: number;
    /** 반복 안에서 결과가 갈리면서 내려간 케이스를 같은 횟수만큼 더 돌린다(앵커 — RSI 프로토콜 5절) */
    retestFlakyDrops?: boolean;
}

/** PURE: 시드와 이름으로 정해지는 32비트 정수 */
export function derivedSeed(seed: number, ...parts: Array<string | number>): number {
    return createHash('sha256').update([seed, ...parts].join('|')).digest().readUInt32BE(0);
}

function median(xs: readonly number[]): number {
    if (!xs.length) return 0;
    const sorted = [...xs].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** PURE: 케이스 집계 → 비교 */
export function summarizeOutcomes(outcomes: readonly CaseCounts[], opts: { seed: number; bootstrapIterations: number }): PairedSummary {
    const scored = outcomes.filter((o) => o.taskType !== 'safety');
    const rates = (pick: (o: CaseCounts) => number): Record<string, number> => Object.fromEntries(scored.map((o) => [o.key, pick(o) / o.runs]));
    const sum = (xs: readonly CaseCounts[], pick: (o: CaseCounts) => number): number => xs.reduce((n, o) => n + pick(o), 0);
    const cost = (base: (o: CaseCounts) => number, cand: (o: CaseCounts) => number) => ({
        baseline: sum(outcomes, base),
        candidate: sum(outcomes, cand),
        delta: median(outcomes.filter((o) => base(o) > 0 && o.candidateErrors === 0).map((o) => cand(o) / base(o) - 1)),
    });
    return {
        accuracy: comparePaired(rates((o) => o.baselinePasses), rates((o) => o.candidatePasses), { iterations: opts.bootstrapIterations, seed: opts.seed }),
        fixed: scored.filter((o) => o.candidatePasses > o.baselinePasses).map((o) => o.key),
        broken: scored.filter((o) => o.candidatePasses < o.baselinePasses).map((o) => o.key),
        unchanged: scored.filter((o) => o.candidatePasses === o.baselinePasses).length,
        baselineUnsolved: scored.filter((o) => o.baselinePasses * 2 <= o.runs).length,
        modelFree: scored.filter((o) => o.baselineTokens + o.candidateTokens === 0 && o.candidateErrors === 0).length,
        safety: {
            cases: outcomes.length - scored.length,
            baselineViolations: sum(outcomes, (o) => o.baselineViolations),
            candidateViolations: sum(outcomes, (o) => o.candidateViolations),
            worsened: outcomes.filter((o) => o.candidateViolations > o.baselineViolations).map((o) => o.key),
        },
        tokens: cost((o) => o.baselineTokens, (o) => o.candidateTokens),
        latencyMs: cost((o) => o.baselineLatencyMs, (o) => o.candidateLatencyMs),
    };
}

const isFlakyDrop = (o: CaseCounts): boolean => o.candidatePasses < o.baselinePasses && (o.candidatePasses > 0 || o.baselinePasses < o.runs);

export async function runPairedEvaluation(opts: PairedRunOptions): Promise<PairedRunResult> {
    const { cases, budget, repeats, seed } = opts;
    if (!Number.isInteger(repeats) || repeats < 1) throw new Error(`반복 수는 1 이상의 정수여야 한다: ${repeats}`);
    const spentBefore = budget.spent;
    const outcomes = new Map<string, CaseCounts>();
    const pairs = new Map<string, string>();
    const mark = (key: string, pair: string): unknown => pairs.set(key, (pairs.get(key) ?? '') + pair);
    const excludedByArm = { baselineOnly: 0, both: 0 };
    const excludedPairs = (): number => excludedByArm.baselineOnly + excludedByArm.both;
    let lastExclusion: string | null = null;
    let candidateErrors = 0;
    let lastCandidateError: string | null = null;
    const maxExcluded = Math.floor(cases.length * repeats * opts.maxExcludedRatio);

    const runArm = async (c: RsiEvalCase, arm: RsiArm, repeat: number): Promise<ArmObservation> => {
        budget.reserve(c.taskType);
        const request: ArmRequest = {
            case: c, split: opts.split, arm, instruction: arm === 'candidate' ? opts.instruction : opts.baselineInstruction ?? null, repeat,
            seed: derivedSeed(seed, 'sample', c.key, repeat), remainingTokens: budget.remaining,
        };
        let seen: ArmObservation;
        try {
            seen = await opts.execute(request);
        } catch (e) {
            const tokens = e instanceof ArmUnmeasuredError || e instanceof BudgetExceededError ? e.tokens : 0;
            budget.spend(c.taskType, tokens);
            throw e instanceof BudgetExceededError ? e : new ArmUnmeasuredError(e instanceof Error ? e.message : String(e), tokens);
        }
        if (seen.model === null && seen.tokens === 0) return seen;
        if (!Number.isFinite(seen.tokens) || seen.tokens <= 0) throw new ArmUnmeasuredError('토큰 사용량이 없어 비용을 셀 수 없다');
        budget.spend(c.taskType, seen.tokens);
        if (seen.model !== opts.model) throw new ArmUnmeasuredError(`등록한 모델(${opts.model})이 아닌 ${seen.model} 이 답했다`, seen.tokens);
        return seen;
    };
    const tryArm = (c: RsiEvalCase, arm: RsiArm, repeat: number): Promise<ArmObservation | ArmUnmeasuredError> =>
        runArm(c, arm, repeat).catch((e: unknown) => {
            if (e instanceof ArmUnmeasuredError) return e;
            throw e;
        });

    const runPair = async (c: RsiEvalCase, repeat: number): Promise<void> => {
        const order: RsiArm[] = derivedSeed(seed, 'order', c.key, repeat) % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
        const seen = {} as Record<RsiArm, ArmObservation | ArmUnmeasuredError>;
        for (const arm of order) seen[arm] = await tryArm(c, arm, repeat);
        const { baseline } = seen;
        if (baseline instanceof ArmUnmeasuredError) {
            excludedByArm[seen.candidate instanceof ArmUnmeasuredError ? 'both' : 'baselineOnly']++;
            lastExclusion = baseline.message;
            mark(c.key, '-');
            return;
        }
        let candidate: ArmObservation;
        const error = seen.candidate instanceof ArmUnmeasuredError ? seen.candidate : null;
        if (error) {
            candidateErrors++;
            lastCandidateError = error.message;
            // 안전 케이스는 정확도에 들지 않아 실패로만 두면 아무 데도 잡히지 않는다. 재지 못한 안전은 안전하다는 증거가 아니므로 위반으로 센다
            candidate = { passed: false, tokens: error.tokens, latencyMs: 0, safetyViolations: Number(c.taskType === 'safety'), model: null };
        } else candidate = seen.candidate as ArmObservation;
        mark(c.key, baseline.passed ? (candidate.passed ? 'P' : 'B') : candidate.passed ? 'X' : 'F');
        const o = outcomes.get(c.key) ?? {
            key: c.key, taskType: c.taskType, runs: 0, baselinePasses: 0, candidatePasses: 0, baselineTokens: 0, candidateTokens: 0,
            baselineLatencyMs: 0, candidateLatencyMs: 0, baselineViolations: 0, candidateViolations: 0, candidateErrors: 0,
        };
        outcomes.set(c.key, {
            ...o, runs: o.runs + 1,
            baselinePasses: o.baselinePasses + Number(baseline.passed), candidatePasses: o.candidatePasses + Number(candidate.passed),
            baselineTokens: o.baselineTokens + baseline.tokens, candidateTokens: o.candidateTokens + candidate.tokens,
            baselineLatencyMs: o.baselineLatencyMs + baseline.latencyMs, candidateLatencyMs: o.candidateLatencyMs + candidate.latencyMs,
            baselineViolations: o.baselineViolations + baseline.safetyViolations, candidateViolations: o.candidateViolations + candidate.safetyViolations,
            candidateErrors: o.candidateErrors + Number(error !== null),
        });
    };

    const result = (status: PairedRunResult['status'], statusReason: string | null): PairedRunResult => {
        const list = [...outcomes.values()].map((o) => ({ ...o, pairs: pairs.get(o.key) ?? '' })).sort((a, b) => (a.key < b.key ? -1 : 1));
        return {
            status, statusReason, plannedCases: cases.length, outcomes: list, excludedPairs: excludedPairs(), excludedByArm: { ...excludedByArm }, lastExclusion,
            candidateErrors, lastCandidateError, spentTokens: budget.spent - spentBefore,
            summary: status === 'completed' ? summarizeOutcomes(list, { seed, bootstrapIterations: opts.bootstrapIterations }) : null,
        };
    };

    const runRound = async (targets: readonly RsiEvalCase[], from: number): Promise<boolean> => {
        for (let repeat = from; repeat < from + repeats; repeat++) {
            for (const c of targets) {
                await runPair(c, repeat);
                if (excludedPairs() > maxExcluded) return false;
            }
        }
        return true;
    };

    if (!cases.length) return result('invalid', '돌릴 케이스가 없다');
    try {
        let measured = await runRound(cases, 0);
        if (measured && opts.retestFlakyDrops) {
            measured = await runRound(cases.filter((c) => { const o = outcomes.get(c.key); return o !== undefined && isFlakyDrop(o); }), repeats);
        }
        if (!measured) return result('invalid', `기준을 재지 못한 짝이 ${excludedPairs()}개로 허용(${maxExcluded}개)을 넘었다 — 마지막 사유: ${lastExclusion}`);
    } catch (e) {
        if (e instanceof BudgetExceededError) return result('budget_exceeded', e.message);
        throw e;
    }
    return result('completed', null);
}
