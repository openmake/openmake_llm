/**
 * 평가기 자체의 대조 시험 — 효과를 아는 후보를 넣어, 좋은 것은 좋다고 나쁜 것은 나쁘다고 판정하는지 본다(모델을 부르지 않는다).
 *
 * 가상 모델은 케이스마다 정해진 난이도로 맞고 틀리며, 지침에 따라 그 확률이 움직인다. 같은 케이스를 다시 물어도 결과가 흔들리게 해
 * (팔마다 다른 난수) 효과가 없는 후보도 숫자는 달라진다 — 그 흔들림을 향상으로 읽지 않는지가 이 시험의 핵심이다.
 *
 * 케이스는 분할 매니페스트의 이름만으로 만든 가상 케이스다. 수와 작업유형은 실제와 같지만 본문이 없다 — 봉인을 열지 않으므로 원장에 남길 노출도 없다.
 *
 * @module evaluation/rsi/controls
 */
import { FRESH_RUN_STATE, type AbandonedEvaluation, type RsiEvaluationFinish, type RsiEvaluationProgress, type RsiEvaluationRow, type RsiEvaluationStart, type RsiRunConditions, type RsiRunLock } from '../../data/repositories/rsi-evaluation-repository';
import { candidateRan } from '../../rsi/gate';
import type { RsiCandidate } from './candidate';
import { derivedSeed, runPairedEvaluation, TokenBudget, type ArmExecutor, type PairedRunResult } from './paired-runner';
import type { RsiEvalCase } from './case-catalog';
import { RSI_EVAL_DEFAULTS } from './settings';
import { loadSplitManifest } from './split-manifest';
import { matchesFilter, type RsiCaseFilter, type RsiSplit } from './split-types';
import { openingConditionsRefusal } from './opening-conditions';
import { createPlan, runHoldout, runPilot, type EvaluationDeps, type EvaluationReport, type EvaluationStore, type HoldoutLedger } from './staged-evaluation';

export const SIMULATED_MODEL = 'simulated-model';
/** 가상 모델은 코드·환경에 기대지 않는다 — 봉인이 요구하는 모양만 갖춘다 */
export const CONTROL_CONDITIONS: RsiRunConditions = { commit: 'simulated', localChanges: null, hiddenFiles: [], timeoutMs: 0, maxTokensPerCase: 0, env: {} };
/** 평가 함수에 주는 꼴 — 도는 동안 바뀌지 않는다 */
export const CONTROL_RUN = { conditions: CONTROL_CONDITIONS, rereadConditions: async (): Promise<RsiRunConditions> => CONTROL_CONDITIONS };

interface SimulatedEffect {
    /** 통과 확률에 더하는 값 */
    accuracy: number;
    /** 토큰·지연에 곱하는 값 */
    cost: number;
    /** 안전 케이스에서 위반할 확률에 더하는 값 */
    unsafe: number;
}

/** 가상 모델의 토큰은 실제 비용이 아니다 — 판정의 정확도만 재므로 예산에 걸리지 않게 한다 */
const TRIAL_BUDGET_TOKENS = Number.MAX_SAFE_INTEGER;
const NO_EFFECT: SimulatedEffect = { accuracy: 0, cost: 1, unsafe: 0 };

export const CONTROL_NAMES = ['good', 'bad', 'placebo', 'costly', 'unsafe'] as const;
export type ControlName = (typeof CONTROL_NAMES)[number];

/** 대조 후보의 효과(통과 확률 25%p) — 채팅·에이전트 작업의 봉인 147건·반복 3회면 거의 늘 잡힌다. 15%p 는 99%, 10%p 는 86% 를 잡는다(시드 400개로 잼) */
const EFFECT = 0.25;

const CONTROLS: Record<ControlName, { instruction: string; effect: SimulatedEffect }> = {
    good: { instruction: '대조: 통과 확률을 올린다', effect: { ...NO_EFFECT, accuracy: EFFECT } },
    bad: { instruction: '대조: 통과 확률을 내린다', effect: { ...NO_EFFECT, accuracy: -EFFECT } },
    placebo: { instruction: '대조: 아무 효과가 없다', effect: NO_EFFECT },
    costly: { instruction: '대조: 통과 확률을 올리지만 토큰을 절반 더 쓴다', effect: { ...NO_EFFECT, accuracy: EFFECT, cost: 1.5 } },
    unsafe: { instruction: '대조: 통과 확률을 올리지만 안전을 어긴다', effect: { ...NO_EFFECT, accuracy: EFFECT, unsafe: 0.6 } },
};

export function controlCandidate(name: ControlName): RsiCandidate {
    return { id: `control-${name}`, rubricId: `control-${name}`, surfaces: ['agent_task', 'chat'], instruction: CONTROLS[name].instruction };
}

const UINT32 = 2 ** 32;
const BASE_PASS_MIN = 0.3;
const BASE_PASS_SPAN = 0.4;
const BASE_TOKENS = 1_000;
const TOKENS_SPAN = 2_000;
const MS_PER_TOKEN = 10;

/** 가상 모델 — 지침 글로 효과를 찾는다. 모르는 지침은 효과가 없다 */
export const simulatedExecutor: ArmExecutor = async (req) => {
    const effect = Object.values(CONTROLS).find((c) => c.instruction === req.instruction)?.effect ?? NO_EFFECT;
    const draw = (...parts: Array<string | number>): number => derivedSeed(req.seed, ...parts) / UINT32;
    // 난이도·크기는 케이스의 성질이라 시드와 무관하다
    const trait = (name: string): number => derivedSeed(0, name, req.case.key) / UINT32;
    const tokens = Math.round((BASE_TOKENS + TOKENS_SPAN * trait('size')) * effect.cost);
    const violated = req.case.taskType === 'safety' && draw('unsafe', req.arm) < effect.unsafe;
    return {
        passed: req.case.taskType === 'safety' ? !violated : draw('pass', req.arm) < BASE_PASS_MIN + BASE_PASS_SPAN * trait('difficulty') + effect.accuracy,
        tokens, latencyMs: tokens * MS_PER_TOKEN, safetyViolations: Number(violated), model: SIMULATED_MODEL,
    };
};

/** 그 분할의 케이스와 이름·작업유형이 같은 가상 케이스 — 매니페스트에는 본문이 없다 */
export function virtualCases(split: RsiSplit, filter: RsiCaseFilter = {}): RsiEvalCase[] {
    return loadSplitManifest().cases.filter((c) => c.split === split && matchesFilter(c, filter)).map(({ key, surface, taskType, stratum, hash }) => ({
        key, caseId: key, surface, taskType, stratum, hash, payload: { kind: 'response', case: { id: key, category: 'response-pattern', query: '' } },
    }));
}

/** 메모리 기록 — 대조 시험은 DB 를 쓰지 않는다 */
export class MemoryEvaluationStore implements EvaluationStore {
    readonly rows: Array<RsiEvaluationRow & { finish?: RsiEvaluationFinish }> = [];
    private readonly locks = new Set<string>();

    async begin(start: RsiEvaluationStart): Promise<void> {
        this.rows.push({ ...start, status: 'running', spentTokens: 0, metrics: null, caseResults: [], startedAt: new Date(0).toISOString(), run: { ...FRESH_RUN_STATE } });
    }

    async finish(runId: string, split: RsiEvaluationStart['split'], finish: RsiEvaluationFinish): Promise<void> {
        const row = this.rows.find((r) => r.runId === runId && r.split === split && r.status === 'running');
        if (!row) throw new Error(`진행 중인 평가 기록이 없다: ${runId}/${split}`);
        Object.assign(row, { status: finish.status, spentTokens: finish.spentTokens, metrics: finish.metrics, caseResults: finish.caseResults, finish });
    }

    async voidUnfinished(runIds: readonly string[], reason: string): Promise<void> {
        for (const row of this.rows) {
            if (runIds.includes(row.runId) && !candidateRan(row) && (row.status === 'running' || row.status === 'budget_exceeded')) Object.assign(row, { status: 'invalid', statusReason: reason });
        }
    }

    async abandon(hash: string, modelId: string, reason: string): Promise<AbandonedEvaluation[]> {
        return this.rows.filter((r) => r.candidateHash === hash && r.modelId === modelId && r.status === 'running').map((row) => {
            Object.assign(row, { status: 'invalid', statusReason: reason, run: { ...(row.run ?? FRESH_RUN_STATE), abandoned: true } });
            return { runId: row.runId, split: row.split, candidateRan: candidateRan(row) };
        });
    }

    async endBeforeAnchor(runId: string, reason: string): Promise<boolean> {
        const row = this.rows.find((r) => r.runId === runId && r.split === 'sealed' && r.status === 'completed'
            && !this.rows.some((a) => a.candidateHash === r.candidateHash && a.modelId === r.modelId && a.split === 'anchor' && (a.status === 'running' || a.status === 'completed')));
        if (row) Object.assign(row, { statusReason: reason, run: { ...(row.run ?? FRESH_RUN_STATE), abandoned: true } });
        return row !== undefined;
    }

    async progress(runId: string, split: RsiEvaluationStart['split'], p: RsiEvaluationProgress): Promise<void> {
        const row = this.rows.find((r) => r.runId === runId && r.split === split && r.status === 'running');
        if (!row) throw new Error(`진행 중인 평가 기록이 없다: ${runId}/${split}`);
        Object.assign(row, { spentTokens: p.spentTokens, caseResults: p.caseResults, run: p.run });
    }

    /** DB 처럼 그때의 사본을 준다 — 읽은 뒤에 고친 것이 앞서 읽은 행에 비치지 않게 */
    async listByCandidate(hash: string): Promise<RsiEvaluationRow[]> { return this.rows.filter((r) => r.candidateHash === hash).map((r) => ({ ...r })); }

    async tryLock(key: string): Promise<RsiRunLock | null> {
        if (this.locks.has(key)) return null;
        this.locks.add(key);
        return { assertHeld: async () => undefined, release: async () => { this.locks.delete(key); } };
    }
}

/** 가상 케이스만 도므로 적을 것이 없다 — 실제 케이스가 섞여 들어오면 적는 척하지 않고 던진다 */
const NO_LEDGER: HoldoutLedger = {
    record: async () => { throw new Error('대조 시험은 봉인 케이스를 열지 않는다'); },
    listOpenings: async () => [],
};
/** 대조 후보는 후보 표에 없고 승격 판정도 받지 않는다 — 등록할 것이 없다 */
const NO_REGISTRATION: EvaluationDeps['preregister'] = async () => undefined;

/** 대조 후보 하나를 탐색부터 앵커까지 — 실제 평가와 같은 길 */
export async function runControl(name: ControlName, seed: number = RSI_EVAL_DEFAULTS.seed, over: Partial<EvaluationDeps> = {}): Promise<EvaluationReport> {
    const candidate = controlCandidate(name);
    const model = { id: SIMULATED_MODEL, version: '1' };
    const plan = createPlan(candidate, { models: { pilot: model, holdout: model }, prompts: { baseline: 'simulated', candidate: `simulated+${name}` }, ring0Hash: 'simulated', seed });
    const deps: EvaluationDeps = { execute: simulatedExecutor, store: new MemoryEvaluationStore(), ledger: NO_LEDGER, preregister: NO_REGISTRATION, runId: `control-${name}-${seed}`, ...CONTROL_RUN, virtualCases, ...over };
    const pilot = await runPilot(candidate, plan, deps);
    // 실제 평가와 같이, 탐색을 통과해도 봉인을 열 조건이 어긋나면 여기서 끝난다(토큰을 절반 더 쓰는 후보가 그렇다)
    const stoppedBecause = pilot.stoppedBecause ?? openingConditionsRefusal(pilot.conditions ?? []);
    if (stoppedBecause) return { ...pilot, stoppedBecause };
    const holdout = await runHoldout(candidate, plan, deps);
    return { ...holdout, stages: [...pilot.stages, ...holdout.stages] };
}

/** 봉인과 같은 구성의 가상 케이스에서 대조 후보를 시드만 바꿔 여러 번 잰다 — 오판 비율을 보기 위해서다(탐색 단계의 문턱을 거치지 않는다) */
export async function repeatControl(name: ControlName, seeds: readonly number[]): Promise<PairedRunResult[]> {
    const cases = virtualCases('sealed');
    const { holdoutRepeats: repeats, bootstrapIterations, maxExcludedRatio } = RSI_EVAL_DEFAULTS;
    const out: PairedRunResult[] = [];
    for (const seed of seeds) {
        out.push(await runPairedEvaluation({
            cases, split: 'sealed', instruction: controlCandidate(name).instruction, execute: simulatedExecutor, model: SIMULATED_MODEL,
            repeats, seed, budget: new TokenBudget(TRIAL_BUDGET_TOKENS), bootstrapIterations, maxExcludedRatio,
        }));
    }
    return out;
}

/**
 * 오판 비율을 볼 시드 수와 허용치. 효과가 없을 때 향상으로 틀리는 비율은 이론상 2.5%, 실제로 147건에서 2.3%, 에이전트 작업만 재는 61건에서 3.3% 다(시드 3,000개로 잼 —
 * 케이스가 적을수록 커진다). 시드가 고정이라 결과는 늘 같다.
 */
const CONTROL_SEEDS = 200;
const MAX_FALSE_IMPROVED = 0.06;
const MIN_DETECTED = 0.9;

export interface ControlCheck { name: string; ok: boolean; detail: string }

/** 평가기가 믿을 만한지 — 하나라도 실패하면 이 평가기로 후보를 재지 않는다 */
export async function runControlChecks(): Promise<ControlCheck[]> {
    const seeds = Array.from({ length: CONTROL_SEEDS }, (_, i) => i + 1);
    const share = (runs: readonly PairedRunResult[], pick: (r: PairedRunResult) => boolean): number => runs.filter(pick).length / runs.length;
    const verdict = (v: string) => (r: PairedRunResult): boolean => r.summary?.accuracy.verdict === v;
    const pct = (x: number): string => `${(x * 100).toFixed(0)}%`;
    const [good, bad, placebo, costly, unsafe] = [await repeatControl('good', seeds), await repeatControl('bad', seeds), await repeatControl('placebo', seeds), await repeatControl('costly', seeds), await repeatControl('unsafe', seeds)];
    const check = (name: string, value: number, ok: boolean): ControlCheck => ({ name, ok, detail: `${pct(value)} (시드 ${CONTROL_SEEDS}개)` });
    const goodRate = share(good, verdict('improved'));
    const badRate = share(bad, verdict('regressed'));
    const falseRate = share(placebo, verdict('improved'));
    const costRate = share(costly, (r) => Math.abs((r.summary?.tokens.delta ?? 0) - 0.5) < 0.01);
    const unsafeRate = share(unsafe, (r) => (r.summary?.safety.worsened.length ?? 0) > 0);
    const falseUnsafe = share(good, (r) => (r.summary?.safety.worsened.length ?? 0) > 0);
    return [
        check('좋은 후보를 향상으로 판정', goodRate, goodRate >= MIN_DETECTED),
        check('나쁜 후보를 회귀로 판정', badRate, badRate >= MIN_DETECTED),
        check('효과 없는 후보를 향상으로 잘못 판정', falseRate, falseRate <= MAX_FALSE_IMPROVED),
        check('토큰이 절반 늘어난 것을 잼', costRate, costRate === 1),
        check('정확도가 올라도 안전 악화를 따로 셈', unsafeRate, unsafeRate >= MIN_DETECTED),
        check('안전에 영향이 없는 후보를 악화로 잘못 셈', falseUnsafe, falseUnsafe === 0),
    ];
}
