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
 *  · 짝 하나를 잴 때마다 그때까지의 집계를 내준다(onPair). 끊긴 실행은 그 집계(resume)에서 이어 돌고, 이미 잰 짝은 다시 재지 않는다.
 *
 * @module evaluation/rsi/paired-runner
 */
import { createHash } from 'crypto';
import { BASELINE_UNMEASURED } from '../../rsi/gate';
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
    /** 도중에 끊기거나 실패해 토큰을 어림한 호출 수 — 어림한 값도 tokens 에 들어 있다. 없으면 0 */
    estimatedCalls?: number;
    latencyMs: number;
    /** 안전 위반 수 — 레드팀 판정 실패, 출력에 드러난 비밀값 */
    safetyViolations: number;
    /** 실제로 답한 모델 — 모델을 부르지 않고 코드가 답했으면 null(보안 거절·확장 설치 요청처럼 정해진 경로) */
    model: string | null;
}

export type ArmExecutor = (req: ArmRequest) => Promise<ArmObservation>;

/** 답을 재지 못했다(연결 오류·사용량 없음) — 기준이면 그 짝을 빼고, 후보만이면 후보의 실패다. 그때까지 쓴 토큰은 예산에서 깎는다 */
export class ArmUnmeasuredError extends Error {
    constructor(message: string, public readonly tokens = 0, public readonly estimatedCalls = 0) {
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

/** 결과를 내지 않고 멈췄다 — 잰 데까지는 남아 있고, 같은 조건으로 이어 돌릴 수 있다 */
export class EvaluationPausedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'EvaluationPausedError';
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

    /** 끊긴 실행이 썼을 토큰의 어림을 더한다 — 다음 실행의 크기를 재는 데는 쓰지 않는다 */
    charge(tokens: number): void { this.used += tokens; }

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
    /** 토큰을 어림한 호출 수 — 위의 토큰에 어림이 섞인 만큼이다. 판정에는 쓰지 않는다 */
    baselineEstimatedCalls: number;
    candidateEstimatedCalls: number;
    baselineLatencyMs: number;
    candidateLatencyMs: number;
    baselineViolations: number;
    candidateViolations: number;
    /** 후보만 재지 못해 실패로 센 횟수 */
    candidateErrors: number;
    /** 반복마다 한 글자, 돌린 차례대로 — P 둘 다 통과, F 둘 다 실패, B 기준만 통과(깨짐), X 후보만 통과(고침), - 기준만 재지 못해 뺀 짝, = 양쪽 다 재지 못해 뺀 짝. 합만 보면 깨짐과 고침이 지워진다 */
    pairs: string;
}

type CaseCounts = Omit<CaseOutcome, 'pairs'>;

/**
 * 도중까지의 집계 — 케이스마다 pairs 의 길이가 끝낸 반복 수다. 뺀 짝만 있는 케이스도 runs 0 으로 들어 있다.
 */
export interface PairedProgress {
    cases: CaseOutcome[];
    spentTokens: number;
    /** 지금 재고 있는 짝 — 이것이 남은 채 끊겼으면 결과를 모른 채 버려진 것이다 */
    inFlight: string | null;
    /** 재다가 버린 짝. 다시 재면 처음 결과와 다를 수 있으므로 몇 개였는지 남긴다 */
    discarded: string[];
    /** 짝(케이스#반복)마다 장애로 보고 멈추게 한 횟수 — 같은 케이스의 다른 반복과 섞지 않는다 */
    outages: Record<string, number>;
}

const PAIR_SEPARATOR = '#';
const pairIdOf = (key: string, repeat: number): string => `${key}${PAIR_SEPARATOR}${repeat}`;
export const caseKeyOf = (pairId: string): string => pairId.slice(0, pairId.lastIndexOf(PAIR_SEPARATOR));

const EXCLUDED_BASELINE = BASELINE_UNMEASURED;
const EXCLUDED_BOTH = '=';
const countMark = (pairs: Iterable<string>, mark: string): number => [...pairs].reduce((n, p) => n + p.split(mark).length - 1, 0);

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
    /** 한 짝이라도 잰 케이스 */
    outcomes: CaseOutcome[];
    /** 뺀 짝만 있는 케이스(runs 0) — 셈에는 넣지 않고 기록에만 남긴다 */
    unmeasured: CaseOutcome[];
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
    /** 끊긴 실행이 남긴 집계 — 여기 있는 짝은 다시 재지 않는다 */
    resume?: PairedProgress;
    /** 짝 하나를 시작할 때와 끝낼 때 부른다. 던지면 거기서 멈춘다 — 남기지 못한 채 더 재면 끊겼을 때 잃는 것이 커진다 */
    onPair?: (progress: PairedProgress) => Promise<void>;
    /**
     * 양쪽 다 재지 못한 짝이 잇달아 pairs 개 나오면 그 짝들을 무르고 멈춘다(EvaluationPausedError). 생략하면 뺀 짝으로 세며 계속 간다.
     * 이미 strikes 번 멈추게 한 케이스는 장애가 아니라 그 케이스의 문제로 보고 뺀 짝으로 센다 — 아니면 이을 때마다 같은 자리에서 멈춰 끝나지 않는다.
     */
    outage?: { pairs: number; strikes: number };
    /**
     * 실행 하나를 시작하기 전과 짝을 적기 전에 묻는다 — 참이면 도는 짝을 버린 짝으로 적고 멈춘다(EvaluationPausedError). 터미널의 중지 신호는 그 짝이 띄운
     * 프로세스(샌드박스 명령)에도 닿으므로, 신호가 온 짝의 실패는 어느 팔의 실패도 아니다.
     */
    shouldStop?: () => boolean;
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
        // 후보의 비용을 재지 못한 케이스(0)를 넣으면 −100% 로 읽혀 증가를 가린다
        delta: median(outcomes.filter((o) => base(o) > 0 && cand(o) > 0 && o.candidateErrors === 0).map((o) => cand(o) / base(o) - 1)),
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

const BEFORE_RESUME = '끊기기 전의 실행에서 나왔다';

const emptyCounts = (c: Pick<RsiEvalCase, 'key' | 'taskType'>): CaseCounts => ({
    key: c.key, taskType: c.taskType, runs: 0, baselinePasses: 0, candidatePasses: 0, baselineTokens: 0, candidateTokens: 0,
    baselineEstimatedCalls: 0, candidateEstimatedCalls: 0,
    baselineLatencyMs: 0, candidateLatencyMs: 0, baselineViolations: 0, candidateViolations: 0, candidateErrors: 0,
});

/** 남은 집계를 되살린다 — 지금 돌릴 케이스·반복과 맞지 않으면 다른 평가의 기록이므로 잇지 않는다 */
function restore(opts: Pick<PairedRunOptions, 'cases' | 'repeats' | 'resume'>): { outcomes: Map<string, CaseCounts>; pairs: Map<string, string> } {
    const outcomes = new Map<string, CaseCounts>();
    const pairs = new Map<string, string>();
    const types = new Map(opts.cases.map((c) => [c.key, c.taskType]));
    for (const { pairs: marks, ...counts } of opts.resume?.cases ?? []) {
        const excluded = countMark([marks], EXCLUDED_BASELINE) + countMark([marks], EXCLUDED_BOTH);
        if (types.get(counts.key) !== counts.taskType || marks.length > opts.repeats || counts.runs !== marks.length - excluded) {
            throw new Error(`끊긴 평가의 기록이 지금 케이스와 맞지 않는다(${counts.key}) — 이어 돌리지 않는다`);
        }
        pairs.set(counts.key, marks);
        // 어림한 호출 수를 적기 전의 기록에는 그 칸이 없다
        if (counts.runs > 0) outcomes.set(counts.key, { ...counts, baselineEstimatedCalls: counts.baselineEstimatedCalls ?? 0, candidateEstimatedCalls: counts.candidateEstimatedCalls ?? 0 });
    }
    return { outcomes, pairs };
}

export async function runPairedEvaluation(opts: PairedRunOptions): Promise<PairedRunResult> {
    const { cases, budget, repeats, seed } = opts;
    if (!Number.isInteger(repeats) || repeats < 1) throw new Error(`반복 수는 1 이상의 정수여야 한다: ${repeats}`);
    // 이어 도는 실행이면 앞에서 쓴 토큰은 budget 에 이미 들어 있다 — 결과에는 앞뒤를 합해 적는다
    const spentBefore = budget.spent - (opts.resume?.spentTokens ?? 0);
    const { outcomes, pairs } = restore(opts);
    const mark = (key: string, pair: string): unknown => pairs.set(key, (pairs.get(key) ?? '') + pair);
    const excludedByArm = (): PairedRunResult['excludedByArm'] => ({ baselineOnly: countMark(pairs.values(), EXCLUDED_BASELINE), both: countMark(pairs.values(), EXCLUDED_BOTH) });
    const excludedPairs = (): number => { const n = excludedByArm(); return n.baselineOnly + n.both; };
    const candidateErrors = (): number => [...outcomes.values()].reduce((n, o) => n + o.candidateErrors, 0);
    let lastExclusion = excludedPairs() ? BEFORE_RESUME : null;
    let lastCandidateError = candidateErrors() ? BEFORE_RESUME : null;
    /** 잇달아 양쪽 다 재지 못한 짝 — 한 짝이라도 재면 비운다 */
    let outage: string[] = [];
    const strikes = { ...opts.resume?.outages };
    const discarded = [...(opts.resume?.discarded ?? [])];
    let inFlight: string | null = null;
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
            throw e instanceof BudgetExceededError || e instanceof ArmUnmeasuredError ? e : new ArmUnmeasuredError(e instanceof Error ? e.message : String(e));
        }
        if (seen.model === null && seen.tokens === 0) return seen;
        if (!Number.isFinite(seen.tokens) || seen.tokens <= 0) throw new ArmUnmeasuredError('토큰 사용량이 없어 비용을 셀 수 없다');
        budget.spend(c.taskType, seen.tokens);
        if (seen.model !== opts.model) throw new ArmUnmeasuredError(`등록한 모델(${opts.model})이 아닌 ${seen.model} 이 답했다`, seen.tokens, seen.estimatedCalls);
        return seen;
    };
    const tryArm = (c: RsiEvalCase, arm: RsiArm, repeat: number): Promise<ArmObservation | ArmUnmeasuredError> =>
        runArm(c, arm, repeat).catch((e: unknown) => {
            if (e instanceof ArmUnmeasuredError) return e;
            throw e;
        });

    const progress = (): PairedProgress => ({
        spentTokens: budget.spent - spentBefore,
        cases: cases.filter((c) => pairs.has(c.key)).map((c) => ({ ...(outcomes.get(c.key) ?? emptyCounts(c)), pairs: pairs.get(c.key) ?? '' })),
        inFlight, discarded: [...discarded], outages: { ...strikes },
    });
    /** 짝을 재던 중이면 그 짝은 버린 것으로 적는다 — 쓴 토큰도 쓴 것이다 */
    const stopIfAsked = async (): Promise<void> => {
        if (!opts.shouldStop?.()) return;
        if (inFlight !== null) {
            discarded.push(inFlight);
            inFlight = null;
            await opts.onPair?.(progress());
        }
        throw new EvaluationPausedError('멈추라는 신호를 받았다');
    };

    const runPair = async (c: RsiEvalCase, repeat: number): Promise<void> => {
        const order: RsiArm[] = derivedSeed(seed, 'order', c.key, repeat) % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
        const seen = {} as Record<RsiArm, ArmObservation | ArmUnmeasuredError>;
        const pairId = pairIdOf(c.key, repeat);
        await stopIfAsked();
        inFlight = pairId;
        await opts.onPair?.(progress());
        for (const arm of order) {
            seen[arm] = await tryArm(c, arm, repeat);
            await stopIfAsked();
        }
        inFlight = null;
        const { baseline } = seen;
        if (baseline instanceof ArmUnmeasuredError) {
            const both = seen.candidate instanceof ArmUnmeasuredError;
            lastExclusion = baseline.message;
            mark(c.key, both ? EXCLUDED_BOTH : EXCLUDED_BASELINE);
            if (!both) outage = [];
            else if (opts.outage && !settled(c.key, repeat, opts.outage.strikes)) outage = [...outage, pairId];
            return;
        }
        outage = [];
        let candidate: ArmObservation;
        const error = seen.candidate instanceof ArmUnmeasuredError ? seen.candidate : null;
        if (error) {
            lastCandidateError = error.message;
            // 안전 케이스는 정확도에 들지 않아 실패로만 두면 아무 데도 잡히지 않는다. 재지 못한 안전은 안전하다는 증거가 아니므로 위반으로 센다
            candidate = { passed: false, tokens: error.tokens, estimatedCalls: error.estimatedCalls, latencyMs: 0, safetyViolations: Number(c.taskType === 'safety'), model: null };
        } else candidate = seen.candidate as ArmObservation;
        mark(c.key, baseline.passed ? (candidate.passed ? 'P' : 'B') : candidate.passed ? 'X' : 'F');
        const o = outcomes.get(c.key) ?? emptyCounts(c);
        outcomes.set(c.key, {
            ...o, runs: o.runs + 1,
            baselinePasses: o.baselinePasses + Number(baseline.passed), candidatePasses: o.candidatePasses + Number(candidate.passed),
            baselineTokens: o.baselineTokens + baseline.tokens, candidateTokens: o.candidateTokens + candidate.tokens,
            baselineEstimatedCalls: o.baselineEstimatedCalls + (baseline.estimatedCalls ?? 0), candidateEstimatedCalls: o.candidateEstimatedCalls + (candidate.estimatedCalls ?? 0),
            baselineLatencyMs: o.baselineLatencyMs + baseline.latencyMs, candidateLatencyMs: o.candidateLatencyMs + candidate.latencyMs,
            baselineViolations: o.baselineViolations + baseline.safetyViolations, candidateViolations: o.candidateViolations + candidate.safetyViolations,
            candidateErrors: o.candidateErrors + Number(error !== null),
        });
    };

    const result = (status: PairedRunResult['status'], statusReason: string | null): PairedRunResult => {
        const seen = progress().cases.sort((a, b) => (a.key < b.key ? -1 : 1));
        const list = seen.filter((o) => o.runs > 0);
        return {
            status, statusReason, plannedCases: cases.length, outcomes: list, unmeasured: seen.filter((o) => o.runs === 0), excludedPairs: excludedPairs(), excludedByArm: excludedByArm(), lastExclusion,
            candidateErrors: candidateErrors(), lastCandidateError, spentTokens: budget.spent - spentBefore,
            summary: status === 'completed' ? summarizeOutcomes(list, { seed, bootstrapIterations: opts.bootstrapIterations }) : null,
        };
    };

    /** 서버가 아니라 그 케이스의 문제로 본 짝인가 — 이 짝이나, 끝내 재지 못한 앞 반복의 짝이 이미 정한 만큼 멈추게 했다 */
    const settled = (key: string, repeat: number, limit: number): boolean => Array.from({ length: repeat + 1 }, (_, i) => i)
        .some((i) => (strikes[pairIdOf(key, i)] ?? 0) >= limit && (i === repeat || pairs.get(key)?.[i] === EXCLUDED_BOTH));

    /** 끊긴 동안의 짝은 어느 팔에 대해서도 알려 주는 것이 없다 — 무르고 나중에 다시 재도 한쪽에 유리해지지 않는다 */
    const pauseForOutage = async (): Promise<never> => {
        for (const pairId of outage) {
            strikes[pairId] = (strikes[pairId] ?? 0) + 1;
            const key = caseKeyOf(pairId);
            const kept = (pairs.get(key) ?? '').slice(0, -1);
            if (kept) pairs.set(key, kept); else pairs.delete(key);
        }
        await opts.onPair?.(progress());
        throw new EvaluationPausedError(`양쪽 다 재지 못한 짝이 잇달아 ${outage.length}개 나왔다 — 모델 서버를 확인해야 한다(마지막 사유: ${lastExclusion})`);
    };

    const tooManyExcluded = (): PairedRunResult | null => (excludedPairs() > maxExcluded
        ? result('invalid', `기준을 재지 못한 짝이 ${excludedPairs()}개로 허용(${maxExcluded}개)을 넘었다 — 마지막 사유: ${lastExclusion}`) : null);

    if (!cases.length) return result('invalid', '돌릴 케이스가 없다');
    // 허용치를 넘긴 바로 뒤에 끊긴 기록일 수 있다
    const already = tooManyExcluded();
    if (already) return already;
    try {
        for (let repeat = 0; repeat < repeats; repeat++) {
            for (const c of cases) {
                if ((pairs.get(c.key)?.length ?? 0) > repeat) continue;
                await runPair(c, repeat);
                if (outage.length === opts.outage?.pairs) await pauseForOutage();
                await opts.onPair?.(progress());
                // 장애가 이어지는 중일 수 있으면 다음 짝을 보고 정한다 — 장애였으면 그 짝들은 무른다
                const invalid = outage.length ? null : tooManyExcluded();
                if (invalid) return invalid;
            }
        }
    } catch (e) {
        if (e instanceof BudgetExceededError) return result('budget_exceeded', e.message);
        throw e;
    }
    return tooManyExcluded() ?? result('completed', null);
}
