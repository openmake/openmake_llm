/**
 * 평가 계획 — 무엇을 어떤 조건으로 잴지. 돌리기 전에 정하고, 해시를 기록과 사전 등록에 남긴다. 결과를 보고 조건을 바꾸면 해시가 달라진다.
 *
 * @module evaluation/rsi/evaluation-plan
 */
import { createHash } from 'crypto';
import { getConfig } from '../../config/env';
import { RSI_GATE_VERSION } from '../../config/rsi-gate';
import type { RsiEvaluationRow } from '../../data/repositories/rsi-evaluation-repository';
import { candidateHash, contentKey, type RsiCandidate } from './candidate';
import { plannedGuidance, type Companions, type PlannedGuidance } from './companion-guidance';
import { RSI_EVAL_DEFAULTS, RSI_MIN_HOLDOUT_REPEATS, RSI_MODEL_GROUP, RSI_SMOKE } from './settings';
import { loadSplitManifest, splitManifestHash } from './split-manifest';
import type { RsiSplit } from './split-types';

const PLAN_VERSION = 4;
/** 앵커 반복을 봉인과 따로 등록할 수 있는 게이트의 판. 그 전의 게이트는 앵커도 등록한 봉인 반복과 같기를 요구하므로 계획에 넣지 않는다 */
const ANCHOR_REPEATS_GATE_VERSION = 2;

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
    /** 연기 시험 — 배관만 보는 몇 건짜리 탐색. 이것이 있는 기록은 어떤 판정에도 쓰지 않는다 */
    smoke?: { cases: number };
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
    /** 연기 시험의 계획 — 케이스 수·반복·예산을 연기 시험의 값으로 한다 */
    smoke?: boolean;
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
    if (input.smoke && (group || input.reevaluation)) throw new Error('연기 시험은 모델 하나로, 재평가와 따로 돌린다');
    const budgetTokens = input.budgetTokens ?? (input.smoke ? RSI_SMOKE.budgetTokens : defaultBudgetTokens(candidate));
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
            repeats: input.smoke ? RSI_SMOKE.repeats : input.pilotRepeats ?? RSI_EVAL_DEFAULTS.pilotRepeats,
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
        ...(input.smoke ? { smoke: { cases: RSI_SMOKE.cases } } : {}),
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

export function assertPlan(candidate: RsiCandidate, plan: EvaluationPlan): void {
    if (plan.candidateHash !== candidateHash(candidate)) throw new Error('평가 계획이 이 후보의 것이 아니다');
    if (plan.splitManifestHash !== splitManifestHash(loadSplitManifest())) throw new Error('평가 계획을 만든 뒤 분할 매니페스트가 바뀌었다 — 계획을 다시 등록해야 한다');
}

/** PURE: 연기 시험의 기록인가 — 배관만 본 것이라 판정·보관·예측·예산에서 뺀다 */
export const isSmokeRow = (row: Pick<RsiEvaluationRow, 'protocol'>): boolean => (row.protocol as { smoke?: unknown }).smoke !== undefined;

/** 예산만 올려 다시 등록한 계획은 같은 계획으로 본다 */
export const isSamePlan = (row: RsiEvaluationRow, plan: EvaluationPlan): boolean => row.protocolHash === planHash({
    ...plan, budgetTokens: row.budgetTokens, ...(plan.group ? { groupBudgetTokens: Number(row.protocol.groupBudgetTokens) } : {}),
});
