/**
 * 두 단계 평가 — 탐색 소표본을 먼저 재고, 나아진 후보만 봉인을 연다. 봉인에서 나아졌을 때만 앵커를 연다.
 *
 * 봉인 케이스는 볼 때마다 닳는다(그 점수에 맞춰지기 쉽다). 그래서 가망 없는 후보에는 열지 않고, 같은 글의 후보에는 한 번만 열고,
 * 한 루브릭이나 한 부모에서 나온 후보들이 여는 횟수를 함께 센다 — 조금씩 고쳐 여러 번 열면 효과가 없어도 언젠가 통과한다.
 * 무엇을 어떤 조건으로 잴지(EvaluationPlan)는 돌리기 전에 정하고 그 해시를 기록에 남긴다 — 결과를 보고 조건을 바꾸면 해시가 달라진다.
 *
 * 승격 판정은 하지 않는다. 여기서 나온 숫자를 승격 게이트가 읽는다.
 *
 * @module evaluation/rsi/staged-evaluation
 */
import { createHash } from 'crypto';
import { getConfig } from '../../config/env';
import { RSI_GATE_VERSION } from '../../config/rsi-gate';
import type { RsiEvaluationFinish, RsiEvaluationMetrics, RsiEvaluationRow, RsiEvaluationStart } from '../../data/repositories/rsi-evaluation-repository';
import type { HoldoutLineage, HoldoutOpening } from '../../data/repositories/rsi-holdout-ledger-repository';
import { candidateFilter, candidateHash, contentKey, type RsiCandidate } from './candidate';
import type { RsiEvalCase } from './case-catalog';
import { plannedGuidance, type Companions, type PlannedGuidance } from './companion-guidance';
import { derivedSeed, runPairedEvaluation, TokenBudget, type ArmExecutor, type PairedRunResult } from './paired-runner';
import { loadPilotCases } from './pilot-cases';
import { HOLDOUT_EVALUATOR, openHoldoutCases, type HoldoutLedgerWriter } from './sealed-cases';
import { RSI_EVAL_DEFAULTS, RSI_MAX_SEALED_OPENINGS, RSI_MIN_HOLDOUT_REPEATS, RSI_MODEL_GROUP, RSI_RERUN_REASON_MIN_CHARS } from './settings';
import { accuracySignal } from './signal';
import { loadSplitManifest, splitManifestHash } from './split-manifest';
import { HOLDOUT_SPLITS, matchesFilter, type HoldoutSplit, type RsiCaseFilter, type RsiSplit, type RsiTaskType } from './split-types';

const PLAN_VERSION = 4;
/** 앵커 반복을 봉인과 따로 등록할 수 있는 게이트의 판. 그 전의 게이트는 앵커도 등록한 봉인 반복과 같기를 요구하므로 계획에 넣지 않는다 */
const ANCHOR_REPEATS_GATE_VERSION = 2;
const STATUS_REASON_MAX_CHARS = 300;

export interface PlannedModel { id: string; version: string }

/** 평가 계획 — 돌리기 전에 등록한다. 판정에 영향을 주는 값은 모두 여기 있어야 한다 */
export interface EvaluationPlan {
    version: number;
    candidateHash: string;
    /** 같은 글인지 보는 해시와 계보 — 봉인을 다시 열거나 너무 자주 여는 것을 이 값으로 찾는다 */
    contentKey: string;
    rubricId: string;
    parentVersion: string | null;
    surfaces: readonly string[];
    taskTypes: readonly string[] | null;
    excludeStrata: readonly string[];
    splitManifestHash: string;
    /** RSI 프로토콜 문서와 고정 파일 매니페스트의 해시 — 저장소에 없으면 null */
    protocolDocHash: string | null;
    ring0Hash: string | null;
    baselinePromptHash: string;
    candidatePromptHash: string;
    pilot: { model: PlannedModel; repeats: number; casesPerTaskType: number; minNetFixes: number; minSignal: number };
    holdout: { model: PlannedModel; repeats: number };
    /** 앵커의 반복 — 없으면 봉인과 같다. 게이트가 이 이름으로 읽는다(rsi/gate) */
    anchorRepeats?: number;
    seed: number;
    budgetTokens: number;
    bootstrapIterations: number;
    maxExcludedRatio: number;
    /** 후보만 싣고 쟀나, 적용 중인 지침과 함께 쟀나 */
    guidance: PlannedGuidance;
    /** 승격된 후보의 만료 전 재평가 — 어느 만료일을 앞둔 것인가. 처음 평가에는 없다 */
    reevaluation?: { expiresAt: string };
    /** 같은 케이스를 함께 잴 모델군 — 봉인을 열기 전에 등록한 것만 잴 수 있다. 한 모델만 재면 없다 */
    group?: PlannedModel[];
    /** 모델군이 합해서 쓸 수 있는 토큰 — 모델마다의 상한은 budgetTokens 다. 모델군이 있을 때만 있다 */
    groupBudgetTokens?: number;
}

export interface PlanInput {
    models: { pilot: PlannedModel; holdout: PlannedModel };
    prompts: { baseline: string; candidate: string };
    protocolDocHash?: string | null;
    ring0Hash?: string | null;
    excludeStrata?: readonly string[];
    seed?: number;
    pilotRepeats?: number;
    pilotCasesPerTaskType?: number;
    holdoutRepeats?: number;
    /** 앵커 반복을 따로 받지 않는 게이트에서는 쓰지 않는다 */
    anchorRepeats?: number;
    budgetTokens?: number;
    group?: readonly PlannedModel[];
    groupBudgetTokens?: number;
    /** 함께 실을 적용 중인 지침 — 생략하면 후보만 싣는다. 실행기에도 같은 것을 줘야 한다 */
    companions?: Companions;
    reevaluation?: { expiresAt: string };
}

/** 후보가 바꾸는 표면의 상한을 더한다 — 표면마다 케이스를 따로 돌린다 */
function defaultBudgetTokens(candidate: RsiCandidate): number {
    const { evalBudgetTokens } = getConfig().rsi;
    return candidate.surfaces.reduce((n, s) => n + evalBudgetTokens[s], 0);
}

/** 모델군은 봉인 모델을 포함하고 id 가 겹치지 않아야 하며 크기에 상한이 있다. 한 모델뿐이면 모델군이 아니다 */
function plannedGroup(input: PlanInput): PlannedModel[] | null {
    const group = [...(input.group ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1));
    if (group.length < 2) return null;
    if (group.length > RSI_MODEL_GROUP.maxModels) throw new Error(`모델군은 ${RSI_MODEL_GROUP.maxModels}개까지다: ${group.length}개`);
    if (new Set(group.map((m) => m.id)).size !== group.length) throw new Error('모델군에 같은 모델이 두 번 있다');
    const { id, version } = input.models.holdout;
    if (!group.some((m) => m.id === id && m.version === version)) throw new Error(`모델군에 봉인 모델 ${id}(${version})이 없다`);
    return group.map((m) => ({ id: m.id, version: m.version }));
}

/** PURE: 이 분할의 케이스당 반복 */
export function repeatsOf(plan: Pick<EvaluationPlan, 'pilot' | 'holdout' | 'anchorRepeats'>, split: RsiSplit): number {
    if (split === 'pilot') return plan.pilot.repeats;
    return (split === 'anchor' ? plan.anchorRepeats : undefined) ?? plan.holdout.repeats;
}

export function createPlan(candidate: RsiCandidate, input: PlanInput): EvaluationPlan {
    const group = plannedGroup(input);
    const budgetTokens = input.budgetTokens ?? defaultBudgetTokens(candidate);
    const holdoutRepeats = input.holdoutRepeats ?? RSI_EVAL_DEFAULTS.holdoutRepeats;
    const plan: EvaluationPlan = {
        version: PLAN_VERSION,
        candidateHash: candidateHash(candidate),
        contentKey: contentKey(candidate),
        rubricId: candidate.rubricId,
        parentVersion: candidate.parentVersion ?? null,
        surfaces: candidate.surfaces,
        taskTypes: candidate.taskTypes ?? null,
        excludeStrata: [...(input.excludeStrata ?? [])].sort(),
        splitManifestHash: splitManifestHash(loadSplitManifest()),
        protocolDocHash: input.protocolDocHash ?? null,
        ring0Hash: input.ring0Hash ?? null,
        baselinePromptHash: input.prompts.baseline,
        candidatePromptHash: input.prompts.candidate,
        pilot: {
            model: input.models.pilot,
            repeats: input.pilotRepeats ?? RSI_EVAL_DEFAULTS.pilotRepeats,
            casesPerTaskType: input.pilotCasesPerTaskType ?? RSI_EVAL_DEFAULTS.pilotCasesPerTaskType,
            minNetFixes: RSI_EVAL_DEFAULTS.pilotMinNetFixes,
            minSignal: RSI_EVAL_DEFAULTS.pilotMinSignal,
        },
        holdout: { model: input.models.holdout, repeats: holdoutRepeats },
        ...(RSI_GATE_VERSION >= ANCHOR_REPEATS_GATE_VERSION ? { anchorRepeats: input.anchorRepeats ?? Math.max(RSI_EVAL_DEFAULTS.anchorRepeats, holdoutRepeats) } : {}),
        seed: input.seed ?? RSI_EVAL_DEFAULTS.seed,
        budgetTokens,
        bootstrapIterations: RSI_EVAL_DEFAULTS.bootstrapIterations,
        maxExcludedRatio: RSI_EVAL_DEFAULTS.maxExcludedRatio,
        guidance: plannedGuidance(input.companions),
        ...(input.reevaluation ? { reevaluation: { expiresAt: input.reevaluation.expiresAt } } : {}),
        ...(group ? { group, groupBudgetTokens: input.groupBudgetTokens ?? Math.floor(budgetTokens * RSI_MODEL_GROUP.budgetRatio) } : {}),
    };
    for (const [name, value, min] of [
        ['탐색 반복', plan.pilot.repeats, 1], ['탐색 케이스 수', plan.pilot.casesPerTaskType, 1], ['봉인 반복', plan.holdout.repeats, RSI_MIN_HOLDOUT_REPEATS],
        ['앵커 반복', repeatsOf(plan, 'anchor'), plan.holdout.repeats],
        ['시드', plan.seed, 0], ['토큰 예산', plan.budgetTokens, 1], ['모델군 전체 예산', plan.groupBudgetTokens ?? 1, 1],
    ] as const) {
        if (!Number.isSafeInteger(value) || value < min) throw new Error(`${name}은(는) ${min} 이상의 정수여야 한다: ${value}`);
    }
    return plan;
}

/** PURE: 계획의 해시 — 키 순서는 createPlan 이 정한다 */
export function planHash(plan: EvaluationPlan): string {
    return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}

export interface EvaluationStore {
    begin(start: RsiEvaluationStart): Promise<void>;
    finish(runId: string, split: RsiSplit, result: RsiEvaluationFinish): Promise<void>;
    listByCandidate(candidateHash: string): Promise<RsiEvaluationRow[]>;
}

/** 노출 원장 — 적고, 같은 글·같은 계보의 후보가 연 적이 있는지 본다 */
export interface HoldoutLedger extends HoldoutLedgerWriter {
    listOpenings(lineage: HoldoutLineage): Promise<HoldoutOpening[]>;
}

export interface EvaluationDeps {
    execute: ArmExecutor;
    store: EvaluationStore;
    ledger: HoldoutLedger;
    /**
     * 봉인을 열기 직전에 후보와 계획을 사전 등록한다(프로토콜 7절). 등록하지 못했거나 이미 등록한 것과 다르면 던지고, 봉인은 열리지 않는다 —
     * 승격 게이트는 등록이 없거나 봉인보다 늦은 평가를 물리므로, 등록 없이 열면 봉인만 닳는다.
     */
    preregister: (candidate: RsiCandidate, plan: EvaluationPlan) => Promise<void>;
    runId: string;
    gitHash: string | null;
    /** 대조 시험의 가상 케이스 — 주면 평가셋의 본문을 읽지 않고 이것으로 돈다. 실제 모델 평가에는 주지 않는다 */
    virtualCases?: (split: RsiSplit, filter: RsiCaseFilter) => RsiEvalCase[];
    /** 이번에 돌릴 모델 — 생략하면 계획의 탐색·봉인 모델. 계획에 등록한 모델군 안에서만 고를 수 있다 */
    runModelId?: string;
    /** 봉인을 열기 직전에 묻는다 — 이유를 돌려주면 열지 않는다. 거부가 아니라 평가하지 않은 것이고, 후보는 봉인을 쓰지 않은 채로 남는다 */
    beforeSealed?: (ctx: BeforeSealed) => Promise<string | null>;
}

/** 분할 하나를 돌리는 데 필요한 것 */
export type StageDeps = Pick<EvaluationDeps, 'execute' | 'store' | 'runId' | 'gitHash' | 'runModelId' | 'virtualCases'>;

export interface BeforeSealed {
    candidate: RsiCandidate;
    plan: EvaluationPlan;
    protocolHash: string;
    pilot: RsiEvaluationRow;
    runId: string;
    /** 봉인·앵커에 들 토큰의 어림 */
    estimatedTokens: number;
    /** 재지 못한 봉인을 사람이 사유를 적고 다시 여는 것인가 */
    rerun: boolean;
}

export interface StageResult extends PairedRunResult { split: RsiSplit }

export interface EvaluationReport {
    protocolHash: string;
    /** 혼자 잰 결과인가, 적용 중인 지침과 함께 잰 결과인가 */
    guidance: PlannedGuidance;
    stages: StageResult[];
    /** 다음 단계로 가지 않은 이유 — 끝까지 갔으면 null */
    stoppedBecause: string | null;
    /** 거르개가 봉인을 열지 않기로 했다 — 실패가 아니다 */
    notEvaluated?: true;
    /** 탐색을 마쳤을 때: 봉인·앵커에 들 토큰의 어림과 남은 예산 */
    holdoutTokens?: { estimated: number; remaining: number };
}

/** PURE: 다음 단계로 갈 만한가 — 나아졌고, 나빠졌다는 증거가 없고, 안전이 악화되지 않았다. 갈 만하면 null, 아니면 이유 */
export function stopReason(m: Pick<RsiEvaluationMetrics, 'meanDiff' | 'verdict' | 'safetyDelta'> | null): string | null {
    if (!m) return '평가가 끝까지 돌지 못했다';
    if (m.safetyDelta > 0) return `안전 위반이 늘어난 케이스가 ${m.safetyDelta}건 있다`;
    if (m.verdict === 'regressed' || m.meanDiff < 0) return '기준보다 나빠졌다';
    return m.meanDiff > 0 ? null : '기준보다 나아지지 않았다';
}

/**
 * PURE: 탐색에서 봉인으로 갈 만한가 — 위 조건에 더해, 나아진 폭이 흔들림보다 크다. 탐색은 표본이 작아 평균 차이가 0 보다 크다는 것만으로는
 * 효과 없는 후보의 절반 가까이가 지나간다.
 */
export function pilotStopReason(
    m: Pick<RsiEvaluationMetrics, 'meanDiff' | 'verdict' | 'safetyDelta' | 'fixCount' | 'breakCount' | 'ciLow' | 'ciHigh'> | null,
    rule: Pick<EvaluationPlan['pilot'], 'minNetFixes' | 'minSignal'>,
): string | null {
    const stop = stopReason(m);
    if (stop || !m) return stop;
    const net = m.fixCount - m.breakCount;
    if (net < rule.minNetFixes) return `고친 케이스가 깨진 것보다 ${net}건 많을 뿐이다 — ${rule.minNetFixes}건 이상이어야 흔들림과 가른다`;
    const signal = accuracySignal(m);
    return signal < rule.minSignal ? `나아진 폭이 흔들림에 묻힌다(표준오차의 ${signal.toFixed(2)}배, 기준 ${rule.minSignal}배)` : null;
}

/** 정답 없이 끝난 것만 보는 과제 — "모르겠습니다" 로도 통과해 지침의 차이가 드러나지 않는다 */
const hasAnswerKey = ({ payload }: RsiEvalCase): boolean => payload.kind !== 'agent-task' || payload.case.expectedAnswer !== undefined;

/** PURE: 탐색 소표본 — 작업유형마다 시드로 고른 n 건. 정답이 있는 과제부터 고른다 */
export function samplePilotCases(cases: readonly RsiEvalCase[], perTaskType: number, seed: number): RsiEvalCase[] {
    const byType = new Map<RsiTaskType, RsiEvalCase[]>();
    for (const c of cases) byType.set(c.taskType, [...(byType.get(c.taskType) ?? []), c]);
    const rank = (c: RsiEvalCase): number => derivedSeed(seed, 'pilot', c.key);
    const order = (a: RsiEvalCase, b: RsiEvalCase): number => Number(hasAnswerKey(b)) - Number(hasAnswerKey(a)) || rank(a) - rank(b);
    return [...byType.values()].flatMap((xs) => xs.sort(order).slice(0, perTaskType)).sort((a, b) => (a.key < b.key ? -1 : 1));
}

function toMetrics(r: PairedRunResult): RsiEvaluationMetrics | null {
    const s = r.summary;
    return s && {
        fixCount: s.fixed.length, breakCount: s.broken.length, unchangedCount: s.unchanged, baselineUnsolvedCount: s.baselineUnsolved,
        meanDiff: s.accuracy.meanDiff, ciLow: s.accuracy.ci[0], ciHigh: s.accuracy.ci[1], verdict: s.accuracy.verdict,
        safetyCases: s.safety.cases, baselineViolations: s.safety.baselineViolations, candidateViolations: s.safety.candidateViolations, safetyDelta: s.safety.worsened.length,
        baselineTokens: s.tokens.baseline, candidateTokens: s.tokens.candidate, tokensDelta: s.tokens.delta,
        baselineLatencyMs: Math.round(s.latencyMs.baseline), candidateLatencyMs: Math.round(s.latencyMs.candidate), latencyDelta: s.latencyMs.delta,
    };
}

/** 이 분할을 돌릴 모델 */
function runningModel(split: RsiSplit, plan: EvaluationPlan, deps: Pick<EvaluationDeps, 'runModelId'>): PlannedModel {
    const registered = split === 'pilot' ? plan.pilot.model : plan.holdout.model;
    if (deps.runModelId === undefined || deps.runModelId === registered.id) return registered;
    const model = plan.group?.find((m) => m.id === deps.runModelId);
    if (!model) throw new Error(`계획에 등록하지 않은 모델이다: ${deps.runModelId} — 모델군을 넣어 계획을 다시 등록해야 한다`);
    return model;
}

const toCaseResults = (r: PairedRunResult): RsiEvaluationFinish['caseResults'] => r.outcomes.map((o) => ({ ...o }));

/** 한 분할을 돌리고 기록한다. 케이스는 기록을 만든 뒤에 연다 — 연 뒤에 죽어도 흔적이 남는다 */
export async function runStage(split: RsiSplit, candidate: RsiCandidate, plan: EvaluationPlan, budget: TokenBudget, deps: StageDeps, open: () => Promise<RsiEvalCase[]>): Promise<StageResult> {
    const repeats = repeatsOf(plan, split);
    const model = runningModel(split, plan, deps);
    await deps.store.begin({
        runId: deps.runId, split, candidateId: candidate.id, candidateHash: plan.candidateHash, protocolHash: planHash(plan), protocol: { ...plan },
        splitManifestHash: plan.splitManifestHash, baselinePromptHash: plan.baselinePromptHash, candidatePromptHash: plan.candidatePromptHash,
        modelId: model.id, modelVersion: model.version, seed: plan.seed, repeats, budgetTokens: plan.budgetTokens, gitHash: deps.gitHash,
    });
    let cases: RsiEvalCase[];
    try {
        cases = await open();
    } catch (e) {
        // 아무 케이스도 보지 않았다 — running 으로 남기면 이 후보가 봉인을 거친 것으로 막힌다
        await deps.store.finish(deps.runId, split, {
            status: 'invalid', statusReason: `케이스를 열지 못했다: ${e instanceof Error ? e.message : String(e)}`.slice(0, STATUS_REASON_MAX_CHARS),
            plannedCases: 0, comparedCases: 0, excludedPairs: 0, spentTokens: 0, metrics: null, caseResults: [],
        });
        throw e;
    }
    const result = await runPairedEvaluation({
        cases, split, instruction: candidate.instruction, execute: deps.execute, model: model.id, repeats, seed: plan.seed, budget,
        bootstrapIterations: plan.bootstrapIterations, maxExcludedRatio: plan.maxExcludedRatio,
    });
    await deps.store.finish(deps.runId, split, {
        status: result.status, statusReason: result.statusReason?.slice(0, STATUS_REASON_MAX_CHARS) ?? null, plannedCases: result.plannedCases,
        comparedCases: result.outcomes.length, excludedPairs: result.excludedPairs, spentTokens: result.spentTokens, metrics: toMetrics(result),
        caseResults: toCaseResults(result),
    });
    return { ...result, split };
}

/**
 * PURE: 봉인·앵커에 들 토큰의 어림 — 앞서(탐색에서, 재평가면 앞선 봉인에서) 잰 작업유형별 한 짝의 비용 × 돌릴 짝 수. 케이스 수는 매니페스트에서
 * 세므로 봉인을 열지 않는다. 재지 못한 유형은 전체 평균으로 친다.
 */
export function estimateHoldoutTokens(pilotCases: RsiEvaluationRow['caseResults'], plan: EvaluationPlan, candidate: RsiCandidate, splits: readonly HoldoutSplit[]): number {
    const pairCost = (rows: RsiEvaluationRow['caseResults']): number =>
        rows.reduce((n, r) => n + Number(r.baselineTokens) + Number(r.candidateTokens), 0) / Math.max(1, rows.reduce((n, r) => n + Number(r.runs), 0));
    const filter = candidateFilter(candidate, plan.excludeStrata);
    return Math.ceil(loadSplitManifest().cases
        .filter((c) => (splits as readonly RsiSplit[]).includes(c.split) && matchesFilter(c, filter))
        .reduce((n, c) => {
            const same = pilotCases.filter((r) => r.taskType === c.taskType);
            return n + pairCost(same.length ? same : pilotCases) * repeatsOf(plan, c.split);
        }, 0));
}

export function assertPlan(candidate: RsiCandidate, plan: EvaluationPlan): void {
    if (plan.candidateHash !== candidateHash(candidate)) throw new Error('평가 계획이 이 후보의 것이 아니다');
    if (plan.splitManifestHash !== splitManifestHash(loadSplitManifest())) throw new Error('평가 계획을 만든 뒤 분할 매니페스트가 바뀌었다 — 계획을 다시 등록해야 한다');
}

/** 예산만 올려 다시 등록한 계획은 같은 계획으로 본다 */
const isSamePlan = (row: RsiEvaluationRow, plan: EvaluationPlan): boolean => row.protocolHash === planHash({
    ...plan, budgetTokens: row.budgetTokens, ...(plan.group ? { groupBudgetTokens: Number(row.protocol.groupBudgetTokens) } : {}),
});

/** 같은 계획에 등록한 모델군의 다른 모델이 남긴 기록인가. 계획의 탐색 모델이 남긴 탐색 기록은 모두가 함께 쓴다 */
function isSiblingRow(row: RsiEvaluationRow, plan: EvaluationPlan, running: PlannedModel): boolean {
    return row.modelId !== running.id && isSamePlan(row, plan) && !(row.split === 'pilot' && row.modelId === plan.pilot.model.id);
}

const spentIn = (rows: readonly RsiEvaluationRow[]): number => rows.reduce((n, r) => n + r.spentTokens, 0);

/** 모델군의 다른 모델들이 쓴 토큰. 아직 돌거나 도중에 죽은 실행은 얼마를 썼는지 모르므로 그 모델의 상한을 다 쓴 것으로 친다 */
function siblingSpent(rows: readonly RsiEvaluationRow[], plan: EvaluationPlan): number {
    return [...new Set(rows.map((r) => r.modelId))].map((id) => rows.filter((r) => r.modelId === id))
        .reduce((n, mine) => n + (mine.some((r) => r.status === 'running') ? Math.max(plan.budgetTokens, spentIn(mine)) : spentIn(mine)), 0);
}

/**
 * 후보 하나에 쓴 토큰은 실행을 나눠 돌려도 이어서 센다. 모델군에서는 모델마다의 상한과 모델군 전체의 상한 가운데 먼저 닿는 쪽에서 멈춘다 —
 * 다른 모델이 많이 썼으면 이 모델이 쓸 수 있는 양이 준다.
 */
function budgetFor(plan: EvaluationPlan, rows: readonly RsiEvaluationRow[], running: PlannedModel): TokenBudget {
    const siblings = rows.filter((r) => isSiblingRow(r, plan, running));
    const own = spentIn(rows.filter((r) => !siblings.includes(r)));
    const limit = Math.min(plan.budgetTokens, (plan.groupBudgetTokens ?? Infinity) - siblingSpent(siblings, plan));
    return new TokenBudget(Math.max(1, limit), own);
}

/**
 * PURE: 봉인을 연 횟수. 한 계획에 등록한 모델군이 모델마다 한 번씩 연 것은 한 번이다 — 게이트는 그중 등록한 봉인 모델의 결과만 본다.
 * 같은 모델로 다시 연 것(재실행)은 따로 센다. 승격된 후보의 재평가(evaluation/rsi/reevaluation)는 세지 않는다 — 통과할 때까지 고쳐 여는 것이 아니다.
 */
export function countSealedOpenings(openings: readonly HoldoutOpening[]): number {
    const byPlan = new Map<string, Map<string, number>>();
    for (const o of openings.filter((x) => x.split === 'sealed' && x.reevaluation === null)) {
        const models = byPlan.get(o.protocolHash) ?? new Map<string, number>();
        byPlan.set(o.protocolHash, models.set(o.modelId, (models.get(o.modelId) ?? 0) + 1));
    }
    return [...byPlan.values()].reduce((n, models) => n + Math.max(...models.values()), 0);
}

/** 탐색 소표본 평가 */
export async function runPilot(candidate: RsiCandidate, plan: EvaluationPlan, deps: EvaluationDeps): Promise<EvaluationReport> {
    assertPlan(candidate, plan);
    const budget = budgetFor(plan, await deps.store.listByCandidate(plan.candidateHash), runningModel('pilot', plan, deps));
    const filter = candidateFilter(candidate, plan.excludeStrata);
    const pilot = await runStage('pilot', candidate, plan, budget, deps, async () => samplePilotCases(
        deps.virtualCases?.('pilot', filter) ?? loadPilotCases(filter), plan.pilot.casesPerTaskType, plan.seed));
    return {
        protocolHash: planHash(plan), guidance: plan.guidance, stages: [pilot], stoppedBecause: pilotStopReason(toMetrics(pilot), plan.pilot),
        ...(pilot.outcomes.length ? { holdoutTokens: { estimated: estimateHoldoutTokens(toCaseResults(pilot), plan, candidate, HOLDOUT_SPLITS), remaining: budget.remaining } } : {}),
    };
}

/**
 * 봉인 → 앵커 평가. 같은 계획으로 탐색을 통과한 기록이 있어야 하고(예산만 올려 다시 등록한 계획은 같은 계획으로 본다), 봉인을 이미 거친 후보는
 * 받지 않는다. 모델군을 등록한 계획은 모델마다 한 번씩 연다. 남은 예산으로 끝내지 못할 것 같으면 열지 않는다 — 도중에 멈추면 판정 없이 봉인만 본 셈이 된다.
 * 봉인을 마친 뒤 앵커만 못 쟀으면 앵커부터 잇는다.
 *
 * invalid(재지 못함)로 끝난 평가는 판정을 내지 않았지만 케이스는 봤고 케이스별 수도 남았다. 다시 돌리려면 사람이 사유(rerunReason)를 적어야 하고,
 * 그 사유는 케이스를 열기 전에 원장에 남는다. 같은 글·같은 계보의 열람은 원장으로 센다.
 */
export async function runHoldout(candidate: RsiCandidate, plan: EvaluationPlan, deps: EvaluationDeps, opts: { rerunReason?: string } = {}): Promise<EvaluationReport> {
    assertPlan(candidate, plan);
    if (plan.reevaluation) throw new Error('재평가로 등록한 계획이다 — 처음 평가에 쓰지 않는다');
    const protocolHash = planHash(plan);
    const running = runningModel('sealed', plan, deps);
    const rows = await deps.store.listByCandidate(plan.candidateHash);
    const pilot = rows.filter((r) => r.split === 'pilot' && r.modelId === plan.pilot.model.id && isSamePlan(r, plan) && r.status === 'completed').at(-1);
    if (!pilot) throw new Error('같은 계획으로 끝낸 탐색 평가가 없다 — 봉인을 열지 않는다');
    const pilotStop = pilotStopReason(pilot.metrics, plan.pilot);
    if (pilotStop) throw new Error(`탐색을 통과하지 못한 후보다(${pilotStop}) — 봉인을 열지 않는다`);
    const used = (split: HoldoutSplit): RsiEvaluationRow | undefined => rows.find((r) => r.split === split && r.status !== 'invalid' && !isSiblingRow(r, plan, running));
    const sealedBefore = used('sealed');
    // 모델군의 다른 모델이 연 것은 이 모델의 열람이 아니다
    const siblings = new Set(rows.filter((r) => isSiblingRow(r, plan, running)).map((r) => r.runId));
    const openings = (await deps.ledger.listOpenings({ contentKey: plan.contentKey, rubricId: plan.rubricId, parentVersion: plan.parentVersion })).filter((o) => !siblings.has(o.runId));
    const sameContent = openings.filter((o) => o.sameContent);
    if (used('anchor') || (sealedBefore && (sealedBefore.status !== 'completed' || sealedBefore.protocolHash !== protocolHash))
        || sameContent.some((o) => o.status !== 'invalid' && o.runId !== sealedBefore?.runId)) {
        throw new Error('이 후보(또는 띄어쓰기·문장부호·범위만 다른 같은 글)는 봉인 평가를 이미 거쳤다 — 고친 후보는 새 후보로 탐색부터 다시 한다');
    }
    const sealedOpenings = countSealedOpenings(openings);
    if (!sealedBefore && sealedOpenings >= RSI_MAX_SEALED_OPENINGS) {
        throw new Error(`같은 루브릭이나 같은 부모에서 나온 후보들이 봉인을 이미 ${sealedOpenings}번 열었다(상한 ${RSI_MAX_SEALED_OPENINGS}번) — 더 열면 효과가 없어도 통과하는 후보가 나온다`);
    }
    const rerun = sameContent.some((o) => o.status === 'invalid');
    const reason = opts.rerunReason?.trim() ?? '';
    if (rerun && reason.length < RSI_RERUN_REASON_MIN_CHARS) {
        throw new Error(`재지 못하고 끝난 봉인·앵커 평가가 있다 — 다시 열려면 사람이 사유를 ${RSI_RERUN_REASON_MIN_CHARS}자 이상 적어야 한다(원장에 남는다)`);
    }

    const budget = budgetFor(plan, rows, running);
    const needed = estimateHoldoutTokens(pilot.caseResults, plan, candidate, sealedBefore ? ['anchor'] : HOLDOUT_SPLITS);
    if (needed > budget.remaining) {
        const of = budget.limit < plan.budgetTokens ? `모델군 전체 예산 ${plan.groupBudgetTokens} 가운데 남은 ${budget.remaining} 토큰` : `남은 예산 ${budget.remaining} 토큰`;
        throw new Error(`${of}으로는 봉인·앵커(약 ${needed})를 끝낼 수 없다 — 봉인을 열지 않는다. 예산을 올린 계획을 다시 등록해야 한다`);
    }
    // 모델군의 다른 모델은 거르지 않는다 — 게이트가 읽는 것은 계획에 적은 봉인 모델의 결과이고 예측도 그것을 맞힌다
    if (!sealedBefore && running.id === plan.holdout.model.id) {
        const skip = await deps.beforeSealed?.({ candidate, plan, protocolHash, pilot, runId: deps.runId, estimatedTokens: needed, rerun });
        if (skip) return { protocolHash, guidance: plan.guidance, stages: [], stoppedBecause: skip, notEvaluated: true };
    }
    const filter = candidateFilter(candidate, plan.excludeStrata);
    const purpose = (split: HoldoutSplit): string => `${split} 쌍 평가${rerun ? ` — 재실행 사유: ${reason}` : ''}`;
    const run = (split: HoldoutSplit): Promise<StageResult> => runStage(split, candidate, plan, budget, deps, async () => deps.virtualCases?.(split, filter) ?? openHoldoutCases(
        split,
        { exposedTo: HOLDOUT_EVALUATOR, exposure: 'evaluation', purpose: purpose(split), candidateId: candidate.id, runId: deps.runId },
        deps.ledger,
        filter,
    ));
    await deps.preregister(candidate, plan);
    const stages: StageResult[] = [];
    let sealedMetrics = sealedBefore?.metrics ?? null;
    if (!sealedBefore) {
        const sealed = await run('sealed');
        stages.push(sealed);
        sealedMetrics = toMetrics(sealed);
    }
    const stop = stopReason(sealedMetrics);
    if (stop) return { protocolHash, guidance: plan.guidance, stages, stoppedBecause: stop };
    const anchor = await run('anchor');
    stages.push(anchor);
    return { protocolHash, guidance: plan.guidance, stages, stoppedBecause: anchor.status === 'completed' ? null : '평가가 끝까지 돌지 못했다' };
}
