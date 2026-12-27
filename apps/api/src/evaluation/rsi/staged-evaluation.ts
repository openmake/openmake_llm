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
import { FRESH_RUN_STATE, type AbandonedEvaluation, type RsiEvaluationRepository, type RsiEvaluationFinish, type RsiEvaluationMetrics, type RsiEvaluationProgress, type RsiEvaluationRow, type RsiEvaluationStart, type RsiRunConditions, type RsiRunLock } from '../../data/repositories/rsi-evaluation-repository';
import type { HoldoutLineage, HoldoutOpening } from '../../data/repositories/rsi-holdout-ledger-repository';
import { candidateRan } from '../../rsi/gate';
import { candidateFilter, type RsiCandidate } from './candidate';
import type { RsiEvalCase } from './case-catalog';
import type { PlannedGuidance } from './companion-guidance';
import { assertPlan, isSmokeRow, planHash, repeatsOf, type EvaluationPlan, type PlannedModel } from './evaluation-plan';
import { pilotHeadroom, type PilotHeadroom } from './headroom';
import {
    closeUnfinished, driftSinceStart, openingRefusal, resumedRun, resumeNotice, resumeRefusal, runOwner, savedProgress, toProgressRow, withRunLock, type LockingStore, type WatchedConditions,
} from './evaluation-resume';
import { openingConditions, openingConditionsRefusal, type OpeningCondition } from './opening-conditions';
import { derivedSeed, EvaluationPausedError, runPairedEvaluation, TokenBudget, type ArmExecutor, type PairedProgress, type PairedRunResult } from './paired-runner';
import { loadPilotCases } from './pilot-cases';
import { pilotRefusalReason, pilotStopReason, stopReason } from './pilot-stop';
import { isSamePlan } from './plan-identity';
import { modelServerRefusal, sealedConditionsRefusal } from './run-conditions';
import { HOLDOUT_EVALUATOR, openHoldoutCases, type HoldoutLedgerWriter } from './sealed-cases';
import { RSI_MAX_SEALED_OPENINGS, RSI_OUTAGE_PAIRS, RSI_OUTAGE_STRIKES, RSI_RERUN_REASON_MIN_CHARS, RSI_STATUS_REASON_MAX_CHARS } from './settings';
import { loadSplitManifest } from './split-manifest';
import { HOLDOUT_SPLITS, matchesFilter, type HoldoutSplit, type RsiCaseFilter, type RsiSplit, type RsiTaskType } from './split-types';

export { assertPlan, createPlan, planHash, repeatsOf, type EvaluationPlan, type PlanInput, type PlannedModel } from './evaluation-plan';

export interface EvaluationStore extends LockingStore {
    begin(start: RsiEvaluationStart): Promise<void>;
    /** 도는 동안 잰 데까지를 적는다 — 끊긴 뒤 여기서 잇는다 */
    progress(runId: string, split: RsiSplit, progress: RsiEvaluationProgress): Promise<void>;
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
    /** 지금의 실행 조건 — 시작할 때 기록에 적고, 끊긴 것을 이을 때 견준다 */
    conditions: RsiRunConditions;
    /** 실행 조건을 다시 읽는다 — 봉인·앵커를 열기 직전과 다 잰 뒤에 처음 읽은 것과 견준다 */
    rereadConditions: WatchedConditions['rereadConditions'];
    /** 대조 시험의 가상 케이스 — 주면 평가셋의 본문을 읽지 않고 이것으로 돈다. 실제 모델 평가에는 주지 않는다 */
    virtualCases?: (split: RsiSplit, filter: RsiCaseFilter) => RsiEvalCase[];
    /** 이번에 돌릴 모델 — 생략하면 계획의 탐색·봉인 모델. 계획에 등록한 모델군 안에서만 고를 수 있다 */
    runModelId?: string;
    /** 봉인을 열기 직전에 묻는다 — 이유를 돌려주면 열지 않는다. 거부가 아니라 평가하지 않은 것이고, 후보는 봉인을 쓰지 않은 채로 남는다 */
    beforeSealed?: (ctx: BeforeSealed) => Promise<string | null>;
    /** 사람이 멈추라고 했나 — 짝 하나를 끝낼 때마다 묻는다 */
    shouldStop?: () => boolean;
    /** 이어 돌리는지, 끊긴 기록을 두고 새로 시작하는지 알린다 */
    notify?: (message: string) => void;
}

/** 분할 하나를 돌리는 데 필요한 것 */
export type StageDeps = Pick<EvaluationDeps, 'execute' | 'store' | 'runId' | 'conditions' | 'rereadConditions' | 'runModelId' | 'virtualCases' | 'shouldStop' | 'notify'>;

/** 한 분할을 어느 잠금 아래에서, 새로 돌리나 끊긴 기록을 잇나 */
export interface StageRun { lock: RsiRunLock; resume?: RsiEvaluationRow }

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

/** runId 는 기록에 적힌 실행 — 이어 돌렸으면 처음 시작한 실행의 번호다 */
export interface StageResult extends PairedRunResult { split: RsiSplit; runId: string }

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
    /** 탐색을 끝까지 쟀을 때: 기준이 틀린 케이스가 통과에 필요한 만큼 있었나 — 알리기만 하고 통과 여부에는 쓰지 않는다 */
    headroom?: PilotHeadroom;
    /** 탐색을 끝까지 쟀을 때: 봉인을 열 조건 — 봉인 단계가 시작할 때 같은 것을 다시 보고 막는다 */
    conditions?: OpeningCondition[];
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
export function runningModel(split: RsiSplit, plan: EvaluationPlan, deps: Pick<EvaluationDeps, 'runModelId'>): PlannedModel {
    const registered = split === 'pilot' ? plan.pilot.model : plan.holdout.model;
    if (deps.runModelId === undefined || deps.runModelId === registered.id) return registered;
    const model = plan.group?.find((m) => m.id === deps.runModelId);
    if (!model) throw new Error(`계획에 등록하지 않은 모델이다: ${deps.runModelId} — 모델군을 넣어 계획을 다시 등록해야 한다`);
    return model;
}

const toCaseResults = (r: PairedRunResult): RsiEvaluationFinish['caseResults'] => [...r.outcomes, ...r.unmeasured].map((o) => ({ ...o }));

/**
 * 한 분할을 돌리고 기록한다. 케이스는 기록을 만든 뒤에 연다 — 연 뒤에 죽어도 흔적이 남는다. 짝 하나를 잴 때마다 잰 데까지를 적어 두고,
 * 끊긴 기록(resume)을 받으면 그 행을 이어받아 남은 짝만 잰다. 멈추면(EvaluationPausedError) 행은 running 으로 남는다.
 */
export async function runStage(split: RsiSplit, candidate: RsiCandidate, plan: EvaluationPlan, budget: TokenBudget, deps: StageDeps, open: (runId: string) => Promise<RsiEvalCase[]>, { lock, resume }: StageRun): Promise<StageResult> {
    const repeats = repeatsOf(plan, split);
    const model = runningModel(split, plan, deps);
    const runId = resume?.runId ?? deps.runId;
    if (split !== 'pilot') {
        const refusal = await openingRefusal(deps);
        if (refusal) throw new Error(`${refusal} — 봉인을 열지 않는다`);
    }
    // 점검하는 사이에 온 신호다 — 기록을 만들면 봉인을 연 것이 된다
    if (deps.shouldStop?.()) throw new EvaluationPausedError(resume ? '멈추라는 신호를 받았다' : `${split} 평가를 시작하기 전에 멈추라는 신호를 받았다 — 이 단계는 아무것도 열지 않았다`);
    if (!resume) {
        // 앞 단계를 마친 뒤 잠금을 잃었으면 그사이 사람이 이 평가를 끝냈을 수 있다(끝낼 때도 같은 잠금을 쥔다)
        await lock.assertHeld();
        await deps.store.begin({
            runId, split, candidateId: candidate.id, candidateHash: plan.candidateHash, protocolHash: planHash(plan), protocol: { ...plan },
            splitManifestHash: plan.splitManifestHash, baselinePromptHash: plan.baselinePromptHash, candidatePromptHash: plan.candidatePromptHash,
            modelId: model.id, modelVersion: model.version, seed: plan.seed, repeats, budgetTokens: plan.budgetTokens, gitHash: deps.conditions.commit,
            conditions: deps.conditions,
        });
    }
    let cases: RsiEvalCase[];
    try {
        cases = await open(runId);
    } catch (e) {
        // 아무 케이스도 보지 않았다 — running 으로 남기면 이 후보가 봉인을 거친 것으로 막힌다. 이어 돌리던 것은 앞에서 봤으므로 그대로 두고 다시 잇게 한다
        if (!resume) {
            await deps.store.finish(runId, split, {
                status: 'invalid', statusReason: `케이스를 열지 못했다: ${e instanceof Error ? e.message : String(e)}`.slice(0, RSI_STATUS_REASON_MAX_CHARS),
                plannedCases: 0, comparedCases: 0, excludedPairs: 0, spentTokens: 0, metrics: null, caseResults: [],
            });
        }
        throw e;
    }
    const { run, lostTokens } = resume ? resumedRun(resume, cases) : { run: FRESH_RUN_STATE, lostTokens: 0 };
    const saved = resume && savedProgress(resume, run, lostTokens);
    let last: PairedProgress | undefined = saved;
    const save = async (progress: PairedProgress): Promise<void> => {
        await lock.assertHeld();
        await deps.store.progress(runId, split, toProgressRow(progress, cases.length, run.resumes));
        last = progress;
    };
    // 이었다는 것을 먼저 적는다 — 첫 짝에서 다시 끊겨도 횟수가 남는다
    if (saved) await save(saved);
    budget.charge(lostTokens);
    let result: PairedRunResult;
    try {
        result = await runPairedEvaluation({
            cases, split, instruction: candidate.instruction, execute: deps.execute, model: model.id, repeats, seed: plan.seed, budget,
            bootstrapIterations: plan.bootstrapIterations, maxExcludedRatio: plan.maxExcludedRatio, shouldStop: deps.shouldStop,
            // 연기 시험은 몇 건뿐이라 이을 것이 없다 — 첫 실패에서 끝낸다
            ...(plan.smoke ? {} : { outage: { pairs: RSI_OUTAGE_PAIRS, strikes: RSI_OUTAGE_STRIKES } }),
            ...(saved ? { resume: saved } : {}),
            onPair: save,
        });
    } catch (e) {
        // 연기 시험은 잇지 않는다 — running 으로 남기면 끝나지 않은 기록만 쌓인다
        if (plan.smoke && e instanceof EvaluationPausedError) {
            const measured = toProgressRow(last ?? { cases: [], spentTokens: 0, inFlight: null, discarded: [], outages: {} }, cases.length, 0);
            await deps.store.finish(runId, split, { ...measured, status: 'invalid', statusReason: e.message, metrics: null });
        }
        throw e;
    }
    const drift = split === 'pilot' ? null : await driftSinceStart(deps);
    if (drift) result = { ...result, status: 'invalid', statusReason: drift, summary: null };
    await lock.assertHeld();
    await deps.store.finish(runId, split, {
        status: result.status, statusReason: result.statusReason?.slice(0, RSI_STATUS_REASON_MAX_CHARS) ?? null, plannedCases: result.plannedCases,
        comparedCases: result.outcomes.length, excludedPairs: result.excludedPairs, spentTokens: result.spentTokens, metrics: toMetrics(result),
        caseResults: toCaseResults(result),
    });
    return { ...result, split, runId };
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
            const same = pilotCases.filter((r) => r.taskType === c.taskType && Number(r.runs) > 0);
            return n + pairCost(same.length ? same : pilotCases) * repeatsOf(plan, c.split);
        }, 0));
}

/** 같은 계획에 등록한 모델군의 다른 모델이 남긴 기록인가. 계획의 탐색 모델이 남긴 탐색 기록은 모두가 함께 쓴다 */
function isSiblingRow(row: RsiEvaluationRow, plan: EvaluationPlan, running: PlannedModel): boolean {
    return row.modelId !== running.id && isSamePlan(row.protocol, plan) && !(row.split === 'pilot' && row.modelId === plan.pilot.model.id);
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

/** 이 후보의 기록 — 연기 시험은 배관만 본 것이라 어떤 판정에도, 이 평가의 예산에도 넣지 않는다 */
async function evaluationRows(plan: EvaluationPlan, deps: Pick<EvaluationDeps, 'store'>): Promise<RsiEvaluationRow[]> {
    return (await deps.store.listByCandidate(plan.candidateHash)).filter((r) => !isSmokeRow(r));
}

/** 탐색 소표본 평가. 끊긴 것이 있으면 잇고, 그 사이 조건이 바뀌었으면 그것을 닫고 새로 시작한다(탐색은 다시 돌려도 닳는 것이 없다) */
export async function runPilot(candidate: RsiCandidate, plan: EvaluationPlan, deps: EvaluationDeps): Promise<EvaluationReport> {
    assertPlan(candidate, plan);
    if (plan.smoke) throw new Error('연기 시험으로 만든 계획이다 — 탐색 평가에 쓰지 않는다');
    const model = runningModel('pilot', plan, deps);
    return withRunLock(deps, runOwner(plan), async (lock) => {
        const rows = await evaluationRows(plan, deps);
        const last = rows.filter((r) => r.split === 'pilot' && r.protocolHash === planHash(plan) && r.modelId === model.id).at(-1);
        const unfinished = last?.status === 'running' ? last : undefined;
        const refusal = unfinished ? resumeRefusal(unfinished, plan, model, deps.conditions) : null;
        if (unfinished) deps.notify?.(refusal ? `끊긴 탐색(실행 ${unfinished.runId})을 잇지 않고 새로 시작한다 — ${refusal}` : resumeNotice(unfinished));
        const filter = candidateFilter(candidate, plan.excludeStrata);
        const sample = (): RsiEvalCase[] => samplePilotCases(deps.virtualCases?.('pilot', filter) ?? loadPilotCases(filter), plan.pilot.casesPerTaskType, plan.seed);
        if (unfinished && refusal) await closeUnfinished(deps.store, unfinished, `잇지 않고 새로 시작함 — ${refusal}`, sample());
        const budget = budgetFor(plan, refusal ? await evaluationRows(plan, deps) : rows, model);
        const pilot = await runStage('pilot', candidate, plan, budget, deps, async () => sample(), { lock, resume: refusal ? undefined : unfinished });
        const headroom = pilot.summary && pilotHeadroom(toCaseResults(pilot), plan.pilot.minNetFixes);
        // 이번에 돌린 모델(runModelId)은 탐색의 것이라 넘기지 않는다 — 봉인은 계획에 적은 모델로 연다
        const conditions = pilot.status === 'completed' ? await inspectOpeningConditions(candidate, plan, { store: deps.store }) : null;
        return {
            protocolHash: planHash(plan), guidance: plan.guidance, stages: [pilot], stoppedBecause: pilotStopReason(toMetrics(pilot), plan.pilot),
            ...(pilot.outcomes.length ? { holdoutTokens: { estimated: estimateHoldoutTokens(toCaseResults(pilot), plan, candidate, HOLDOUT_SPLITS), remaining: budget.remaining } } : {}),
            ...(headroom ? { headroom } : {}), ...(conditions ? { conditions } : {}),
        };
    });
}

export const HOLDOUT_REASON_NEEDED = `재지 못하고 끝난 봉인·앵커 평가가 있다 — 다시 열려면 사람이 사유를 ${RSI_RERUN_REASON_MIN_CHARS}자 이상 적어야 한다(원장에 남는다)`;

/** 봉인을 열기 전에 기록과 원장에서 정해지는 것 — 실행기와 사전 점검(preflight)이 같은 것을 본다 */
export interface HoldoutState {
    /** 같은 계획으로 끝낸 탐색 — 없으면 아직 재지 않은 것이다 */
    pilot?: RsiEvaluationRow;
    /** 봉인을 열 수 없는 이유 — 탐색 쪽과, 이미 연 것·횟수 쪽 */
    pilotRefusal: string | null;
    openingRefusal: string | null;
    /** 봉인을 열 조건마다 맞는지와 잰 값 — 봉인을 이미 시작했으면 다시 묻지 않는다(null) */
    conditions: OpeningCondition[] | null;
    /** 탐색을 잰 모델 서버가 지금의 것과 다르거나 견줄 수 없는 이유 — 탐색이 없거나 봉인을 이미 시작했으면 묻지 않는다 */
    modelServerRefusal: string | null;
    /** 봉인을 잰 모델 서버가 지금의 것과 다르거나 견줄 수 없는 이유 — 앵커를 처음 열 차례일 때만 묻는다. 이미 시작한 앵커는 실행 조건 전체를 견준다 */
    anchorServerRefusal: string | null;
    sealedBefore?: RsiEvaluationRow;
    /** 이어 돌릴 끊긴 봉인·앵커 */
    unfinished?: RsiEvaluationRow;
    /** 같은 계보의 후보들이 봉인을 연 횟수 */
    sealedOpenings: number;
    /** 재지 못하고 끝난 것을 다시 여는가 — 사람이 사유를 적어야 한다 */
    rerun: boolean;
    budget: TokenBudget;
    /** 남은 봉인·앵커에 들 토큰의 어림 — 탐색을 재기 전에는 null */
    needed: number | null;
    budgetRefusal: string | null;
}

/** 이미 시작한 봉인·앵커 — 후보를 한 번도 돌리지 못하고 끝난 것은 뺀다 */
const firstStarted = (rows: readonly RsiEvaluationRow[], split: HoldoutSplit): RsiEvaluationRow | undefined =>
    rows.find((r) => r.split === split && (r.status !== 'invalid' || candidateRan(r)));

/** 이 모델이 이미 시작한 것 */
const startedRow = (rows: readonly RsiEvaluationRow[], split: HoldoutSplit, plan: EvaluationPlan, running: PlannedModel): RsiEvaluationRow | undefined =>
    firstStarted(rows.filter((r) => !isSiblingRow(r, plan, running)), split);

/** PURE: 봉인을 통과했고 앵커를 처음 열 차례인가 — 사람이 끝낸 것은 아니다 */
const awaitsAnchor = (sealed: RsiEvaluationRow | undefined, anchor: RsiEvaluationRow | undefined): sealed is RsiEvaluationRow =>
    sealed?.status === 'completed' && !sealed.run?.abandoned && !anchor && stopReason(sealed.metrics) === null;

/** 탐색 기록에서 정해지는 것 */
function pilotState(rows: readonly RsiEvaluationRow[], plan: EvaluationPlan, running: PlannedModel): Pick<HoldoutState, 'pilot' | 'pilotRefusal' | 'conditions' | 'sealedBefore'> {
    const pilots = rows.filter((r) => r.split === 'pilot' && r.modelId === plan.pilot.model.id && r.status === 'completed');
    const samePlan = pilots.filter((r) => isSamePlan(r.protocol, plan));
    const pilot = samePlan.at(-1);
    const pilotRefusal = pilotRefusalReason(pilot, plan.pilot);
    const sealedBefore = startedRow(rows, 'sealed', plan, running);
    return { pilot, pilotRefusal, sealedBefore, conditions: sealedBefore ? null : openingConditions({ pilot, finishedPilots: samePlan.length, pilotRefusal, lastPilot: pilots.at(-1), ring0Hash: plan.ring0Hash }) };
}

/** 봉인을 열 조건만 본다 — 평가 기록만 읽는다. 봉인 파일도 원장도 읽지 않고, 아무것도 적지 않는다. 봉인을 이미 시작했으면 null */
export async function inspectOpeningConditions(candidate: RsiCandidate, plan: EvaluationPlan, deps: Pick<EvaluationDeps, 'store' | 'runModelId'>): Promise<OpeningCondition[] | null> {
    assertPlan(candidate, plan);
    return pilotState(await evaluationRows(plan, deps), plan, runningModel('sealed', plan, deps)).conditions;
}

/** 이 후보의 봉인을 지금 열 수 있는지 본다. 아무것도 열거나 적지 않는다 */
export async function inspectHoldout(candidate: RsiCandidate, plan: EvaluationPlan, deps: Pick<EvaluationDeps, 'store' | 'ledger' | 'conditions' | 'runModelId'>): Promise<HoldoutState> {
    const running = runningModel('sealed', plan, deps);
    const rows = await evaluationRows(plan, deps);
    const { pilot, pilotRefusal, conditions, sealedBefore } = pilotState(rows, plan, running);
    const anchorBefore = startedRow(rows, 'anchor', plan, running);
    const unfinished = [sealedBefore, anchorBefore].find((r) => r?.status === 'running');
    const cannotResume = unfinished ? resumeRefusal(unfinished, plan, running, deps.conditions) : null;
    // 모델군의 다른 모델이 연 것은 이 모델의 열람이 아니다
    const siblings = new Set(rows.filter((r) => isSiblingRow(r, plan, running)).map((r) => r.runId));
    const openings = (await deps.ledger.listOpenings({ contentKey: plan.contentKey, rubricId: plan.rubricId, parentVersion: plan.parentVersion })).filter((o) => !siblings.has(o.runId));
    const sameContent = openings.filter((o) => o.sameContent);
    const mine = [sealedBefore?.runId, unfinished?.runId];
    const alreadyDone = (anchorBefore && anchorBefore !== unfinished)
        || (sealedBefore && sealedBefore !== unfinished && (sealedBefore.status !== 'completed' || sealedBefore.run?.abandoned || sealedBefore.protocolHash !== planHash(plan)))
        || sameContent.some((o) => (o.status !== 'invalid' || o.candidateRan) && !mine.includes(o.runId));
    const sealedOpenings = countSealedOpenings(openings);
    // 기록만 만들고 케이스를 열기 전에 끊겼으면 아직 연 것이 아니다 — 이번에 여는 것으로 센다
    const opensSealed = !sealedBefore || (sealedBefore === unfinished && !openings.some((o) => o.split === 'sealed' && o.runId === unfinished.runId));

    const budget = budgetFor(plan, rows, running);
    const needed = pilot ? estimateHoldoutTokens(pilot.caseResults, plan, candidate, sealedBefore ? ['anchor'] : HOLDOUT_SPLITS) : null;
    const of = budget.limit < plan.budgetTokens ? `모델군 전체 예산 ${plan.groupBudgetTokens} 가운데 남은 ${budget.remaining} 토큰` : `남은 예산 ${budget.remaining} 토큰`;
    return {
        pilot, pilotRefusal, conditions, sealedBefore, unfinished, sealedOpenings, budget, needed,
        modelServerRefusal: pilot && !sealedBefore ? modelServerRefusal(pilot.conditions, deps.conditions, 'pilot') : null,
        anchorServerRefusal: awaitsAnchor(sealedBefore, anchorBefore) ? modelServerRefusal(sealedBefore.conditions, deps.conditions, 'sealed') : null,
        rerun: !unfinished && sameContent.some((o) => o.status === 'invalid'),
        openingRefusal: unfinished && cannotResume
            ? `이 후보는 봉인 평가를 이미 거쳤다 — 끊긴 ${unfinished.split} 평가(실행 ${unfinished.runId})가 있지만 이을 수 없다: ${cannotResume}. 시작할 때의 조건으로 같은 명령을 돌려야 이어진다. 돌아갈 수 없으면 --stage abandon 으로 끝낸다`
            : sealedBefore?.status === 'completed' && sealedBefore.run?.abandoned ? '봉인을 마친 뒤 앵커를 열기 전에 사람이 끝낸 평가다 — 같은 글로 앵커도 봉인도 다시 열지 않는다. 고친 후보는 새 후보로 탐색부터 다시 한다'
            : alreadyDone ? '이 후보(또는 띄어쓰기·문장부호·범위만 다른 같은 글)는 봉인 평가를 이미 거쳤다(끝내지 못했어도 후보를 한 번이라도 돌렸으면 거친 것이다) — 고친 후보는 새 후보로 탐색부터 다시 한다'
                : opensSealed && sealedOpenings >= RSI_MAX_SEALED_OPENINGS
                    ? `같은 루브릭이나 같은 부모에서 나온 후보들이 봉인을 이미 ${sealedOpenings}번 열었다(상한 ${RSI_MAX_SEALED_OPENINGS}번) — 더 열면 효과가 없어도 통과하는 후보가 나온다`
                    : null,
        budgetRefusal: !unfinished && needed !== null && needed > budget.remaining
            ? `${of}으로는 봉인·앵커(약 ${needed})를 끝낼 수 없다 — 봉인을 열지 않는다. 예산을 올린 계획을 다시 등록해야 한다` : null,
    };
}

/**
 * 봉인 → 앵커 평가. 같은 계획으로 탐색을 통과한 기록이 있어야 하고(예산만 올려 다시 등록한 계획은 같은 계획으로 본다), 봉인을 열 조건(opening-conditions)이
 * 하나라도 어긋나거나 탐색을 다른 모델 서버로 쟀으면 봉인을 읽지 않고 멈춘다. 앵커를 처음 열 때도 봉인을 잰 서버인지 본다. 봉인을 이미 거친 후보는 받지 않는다. 모델군을 등록한 계획은 모델마다 한 번씩 연다. 남은 예산으로 끝내지 못할 것 같으면 열지 않는다 — 도중에 멈추면 판정 없이 봉인만 본 셈이 된다.
 * 봉인을 마친 뒤 앵커만 못 쟀으면 앵커부터 잇는다.
 *
 * 한 짝이라도 재고 끝난 평가는 왜 끝났든(invalid 포함) 결과를 본 것이다 — 도중의 결과는 기록에서 읽을 수 있어, 다시 열면 좋은 쪽을 고르는 것이 된다.
 * 후보를 한 번도 돌리지 못하고 끝난 것만 다시 돌린다. 사람이 사유(rerunReason)를 적어야 하고, 그 사유는 케이스를 열기 전에 원장에 남는다. 같은 글·같은 계보의
 * 열람은 원장으로 센다.
 *
 * 도중에 끊긴(running) 봉인·앵커는 같은 계획·모델·커밋이면 이어 돌린다. 이미 열기로 한 것이므로 사유·예측·예산 어림을 다시 묻지 않는다.
 */
export async function runHoldout(candidate: RsiCandidate, plan: EvaluationPlan, deps: EvaluationDeps, opts: { rerunReason?: string } = {}): Promise<EvaluationReport> {
    assertPlan(candidate, plan);
    if (plan.reevaluation) throw new Error('재평가로 등록한 계획이다 — 처음 평가에 쓰지 않는다');
    if (plan.smoke) throw new Error('연기 시험으로 만든 계획이다 — 봉인을 열지 않는다');
    const refusal = sealedConditionsRefusal(deps.conditions);
    if (refusal) throw new Error(refusal);
    return withRunLock(deps, runOwner(plan), (lock) => holdoutUnderLock(candidate, plan, deps, opts, lock));
}

/**
 * 끊긴 평가를 사람이 끝낸다 — 원래 조건으로 돌아갈 수 없어 이을 수 없을 때. 봉인을 연 것은 그대로 센다. 후보를 한 번이라도 돌렸으면 결과를 본 것이므로
 * 같은 글로 봉인을 다시 열 수 없다(재평가면 만료일이 한 번 미뤄지고, 잰 짝은 다음 판정에 더해진다). 후보를 한 번도 돌리지 못했으면 사유를 적고 다시 열 수 있다.
 *
 * 봉인을 통과하고 앵커를 열지 않은 것도 끝낸다 — 봉인을 잰 모델 서버로 돌아갈 수 없으면 앵커를 열 길이 없다. 봉인의 결과는 그대로 두고 끝냈다는 것만 적는다.
 * 앵커가 없으므로 게이트는 통과시키지 않고, 끝낸 뒤에는 앵커를 열지 않는다. 시작한 앵커가 있으면 앵커만 끝낸다. 봉인에서 멈춘 것과 앵커까지 간 것은 이미 끝난 것이라 받지 않는다.
 */
export async function abandonEvaluation(
    plan: Pick<EvaluationPlan, 'candidateHash'>, model: Pick<PlannedModel, 'id'>, reason: string,
    deps: { store: LockingStore & Pick<RsiEvaluationRepository, 'abandon' | 'endBeforeAnchor' | 'listByCandidate'> },
): Promise<AbandonedEvaluation[]> {
    if (reason.trim().length < RSI_RERUN_REASON_MIN_CHARS) throw new Error(`끝내려면 사유를 ${RSI_RERUN_REASON_MIN_CHARS}자 이상 적어야 한다(기록에 남는다)`);
    const why = `사람이 끝냄: ${reason.trim()}`.slice(0, RSI_STATUS_REASON_MAX_CHARS);
    return withRunLock(deps, runOwner(plan), async () => {
        const ended = await deps.store.abandon(plan.candidateHash, model.id, why);
        // 이번에 앵커를 끝냈으면 봉인은 건드리지 않는다 — 한 번도 재지 못한 앵커는 사유를 적고 다시 열 수 있다. 봉인까지 끝내려면 사람이 한 번 더 돌린다
        if (ended.some((e) => e.split === 'anchor')) return ended;
        const rows = (await deps.store.listByCandidate(plan.candidateHash)).filter((r) => r.modelId === model.id && !isSmokeRow(r) && (r.protocol as Partial<EvaluationPlan>).reevaluation === undefined);
        const sealed = firstStarted(rows, 'sealed');
        if (!awaitsAnchor(sealed, firstStarted(rows, 'anchor')) || !(await deps.store.endBeforeAnchor(sealed.runId, why))) return ended;
        return [...ended, { runId: sealed.runId, split: 'sealed', candidateRan: true, beforeAnchor: true }];
    });
}

async function holdoutUnderLock(candidate: RsiCandidate, plan: EvaluationPlan, deps: EvaluationDeps, opts: { rerunReason?: string }, lock: RsiRunLock): Promise<EvaluationReport> {
    const protocolHash = planHash(plan);
    const { pilot, sealedBefore, unfinished, budget, needed, rerun, ...state } = await inspectHoldout(candidate, plan, deps);
    // 조건에는 탐색을 통과했는지가 들어 있다. 봉인을 이미 시작했으면 조건은 묻지 않고 탐색 기록만 본다
    const refusal = openingConditionsRefusal(state.conditions ?? []) ?? state.pilotRefusal ?? state.modelServerRefusal ?? state.anchorServerRefusal ?? state.openingRefusal;
    if (!pilot || needed === null || refusal) throw new Error(refusal ?? '탐색 기록이 없다');
    const reason = opts.rerunReason?.trim() ?? '';
    if (rerun && reason.length < RSI_RERUN_REASON_MIN_CHARS) throw new Error(HOLDOUT_REASON_NEEDED);
    if (state.budgetRefusal) throw new Error(state.budgetRefusal);
    if (deps.shouldStop?.()) throw new EvaluationPausedError('봉인을 열기 전에 멈추라는 신호를 받았다 — 아무것도 열지 않았다');
    // 모델군의 다른 모델은 거르지 않는다 — 게이트가 읽는 것은 계획에 적은 봉인 모델의 결과이고 예측도 그것을 맞힌다
    if (!sealedBefore && runningModel('sealed', plan, deps).id === plan.holdout.model.id) {
        const skip = await deps.beforeSealed?.({ candidate, plan, protocolHash, pilot, runId: deps.runId, estimatedTokens: needed, rerun });
        if (skip) return { protocolHash, guidance: plan.guidance, stages: [], stoppedBecause: skip, notEvaluated: true };
    }
    const filter = candidateFilter(candidate, plan.excludeStrata);
    // 이어 도는 봉인에 붙는 앵커도 같은 실행이다
    const stageDeps: StageDeps = unfinished ? { ...deps, runId: unfinished.runId } : deps;
    const run = (split: HoldoutSplit): Promise<StageResult> => {
        const resume = unfinished?.split === split ? unfinished : undefined;
        const purpose = `${split} 쌍 평가${resume ? ' — 끊긴 실행을 이어 돌림' : rerun ? ` — 재실행 사유: ${reason}` : ''}`;
        return runStage(split, candidate, plan, budget, stageDeps, async (runId) => deps.virtualCases?.(split, filter) ?? openHoldoutCases(
            split,
            { exposedTo: HOLDOUT_EVALUATOR, exposure: 'evaluation', purpose, candidateId: candidate.id, runId },
            deps.ledger,
            filter,
        ), { lock, resume });
    };
    await deps.preregister(candidate, plan);
    if (unfinished) deps.notify?.(resumeNotice(unfinished));
    const stages: StageResult[] = [];
    let sealedMetrics = sealedBefore?.metrics ?? null;
    if (!sealedBefore || sealedBefore === unfinished) {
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
