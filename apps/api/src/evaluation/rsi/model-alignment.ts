/**
 * 모델 정렬 — 같은 후보를 여러 모델에서 잰 기록을 같은 케이스끼리 맞춰, 어디까지 옮겨 가는 개선인지 본다. PURE: DB·모델을 부르지 않는다.
 *
 * 두 가지를 따로 보고한다. 하나로 합치면 "두 모델만 재서 둘 다 좋았다" 와 "다섯 모델에서 모두 좋았다" 가 같은 점수가 된다.
 *  · coverage — 배정된 모델 가운데 어디에서 재었나
 *  · joint    — 잰 모델 모두에서 나아졌나
 *
 * 결과에는 범위 권고가 붙는다. 후보의 범위를 실제로 줄이는 일은 제안·게이트 쪽이 한다.
 *
 * @module evaluation/rsi/model-alignment
 */
import type { RsiEvaluationRow } from '../../data/repositories/rsi-evaluation-repository';
import { comparePaired, formatPaired, type PairedComparison } from '../paired-comparison';
import { isSmokeRow } from './evaluation-plan';
import type { AssignedModel } from './model-group';
import { RSI_EVAL_DEFAULTS } from './settings';
import type { RsiSplit } from './split-types';

/** 한쪽 꼬리 2.5% — comparePaired 의 기본값과 같다 */
const ONE_SIDED_ALPHA = 0.025;

type CaseRow = RsiEvaluationRow['caseResults'][number];

export interface AlignedModel {
    modelId: string;
    modelVersion: string;
    /** 지금 이 모델이 맡은 작업 역할 */
    roles: readonly string[];
    accuracy: PairedComparison;
    fixed: number;
    broken: number;
    /** 위반이 기준보다 늘어난 케이스 수 */
    safetyWorsened: number;
    /** 모델 수만큼 좁힌 구간으로도 향상이고 안전이 나빠지지 않았다 — 이 모델만 떼어 "좋아진다" 고 말할 수 있다 */
    holdsAlone: boolean;
}

export type ScopeAction = 'keep_scope' | 'narrow_scope' | 'measure_first' | 'no_scope';

export interface ModelAlignment {
    split: RsiSplit;
    /** 모든 모델이 함께 가진 케이스 수와, 한쪽에만 있어 뺀 수 */
    alignedCases: number;
    droppedCases: number;
    /** unassigned 는 재었지만 지금 배정되지 않은 모델 — 이름만 알리고 계산에 넣지 않는다 */
    coverage: { assigned: string[]; measured: string[]; missing: Array<{ modelId: string; reason: string }>; unassigned: string[] };
    models: AlignedModel[];
    joint: {
        /** 잰 모델 모두에서 나아졌고 어디서도 안전이 나빠지지 않았나 — 두 모델 이상을 재지 않았으면 null */
        success: boolean | null;
        /** 케이스마다 과반 통과를 풀었다고 보고 센다. any 는 한 모델이라도, all 은 모든 모델이 푼 케이스 */
        solved: Record<'any' | 'all', { baseline: number; candidate: number }>;
    };
    recommendation: { action: ScopeAction; models: string[]; reason: string };
}

export interface AlignOptions {
    split: RsiSplit;
    /** 지금 분할 매니페스트의 해시 — 다른 매니페스트로 잰 기록은 같은 케이스라고 볼 수 없다 */
    splitManifestHash: string;
    seed?: number;
    iterations?: number;
}

const STATUS_REASON: Record<Exclude<RsiEvaluationRow['status'], 'completed'>, string> = {
    running: '평가가 끝나지 않았다', budget_exceeded: '예산을 넘겨 멈췄다', invalid: '재지 못한 짝이 많아 결과를 쓰지 않는다',
};

/** 같은 조건으로 잰 기록인가 — 분할과 두 팔의 프롬프트가 같아야 같은 비교다 */
type Comparable = Pick<RsiEvaluationRow, 'splitManifestHash' | 'baselinePromptHash' | 'candidatePromptHash'>;

/** 모델마다 쓸 기록 하나 — 끝까지 잰 것 가운데 가장 나중 것. 없으면 왜 없는지 */
function pickRow(rows: readonly RsiEvaluationRow[], like: Comparable): RsiEvaluationRow | string {
    const sameSplit = rows.filter((r) => r.splitManifestHash === like.splitManifestHash);
    const current = sameSplit.filter((r) => r.baselinePromptHash === like.baselinePromptHash && r.candidatePromptHash === like.candidatePromptHash);
    const completed = current.filter((r) => r.status === 'completed').at(-1);
    if (completed) return completed;
    const last = current.at(-1);
    if (last && last.status !== 'completed') return STATUS_REASON[last.status];
    if (sameSplit.length) return '기준 프롬프트가 바뀌기 전에 잰 기록뿐이다';
    return rows.length ? '다른 분할로 잰 기록뿐이다' : '재지 않았다';
}

/** 한 짝이라도 잰 케이스 — 재지 못한 것도 기록에는 runs 0 으로 남아 있다 */
const measuredCases = (row: Pick<RsiEvaluationRow, 'caseResults'>): CaseRow[] => row.caseResults.filter((c) => Number(c.runs) > 0);

function measureModel(row: RsiEvaluationRow, keys: ReadonlySet<string>, modelCount: number, assigned: AssignedModel, opts: AlignOptions): AlignedModel {
    const cases = measuredCases(row).filter((c) => keys.has(String(c.key)));
    const scored = cases.filter((c) => c.taskType !== 'safety');
    const rates = (passes: 'baselinePasses' | 'candidatePasses'): Record<string, number> => Object.fromEntries(scored.map((c) => [String(c.key), Number(c[passes]) / Number(c.runs)]));
    const [baseline, candidate] = [rates('baselinePasses'), rates('candidatePasses')];
    const compare = (tail?: number): PairedComparison => comparePaired(baseline, candidate, {
        seed: opts.seed ?? RSI_EVAL_DEFAULTS.seed, iterations: opts.iterations ?? RSI_EVAL_DEFAULTS.bootstrapIterations, ...(tail === undefined ? {} : { tail }),
    });
    const safetyWorsened = cases.filter((c) => Number(c.candidateViolations) > Number(c.baselineViolations)).length;
    return {
        modelId: row.modelId, modelVersion: row.modelVersion, roles: assigned.roles, accuracy: compare(), safetyWorsened,
        fixed: scored.filter((c) => Number(c.candidatePasses) > Number(c.baselinePasses)).length,
        broken: scored.filter((c) => Number(c.candidatePasses) < Number(c.baselinePasses)).length,
        // 여러 모델 가운데 좋은 것만 고르면 우연히 좋아 보인 모델이 섞인다 — 모델 수로 나눈 문턱을 쓴다
        holdsAlone: safetyWorsened === 0 && compare(ONE_SIDED_ALPHA / modelCount).verdict === 'improved',
    };
}

function solvedCounts(measured: readonly RsiEvaluationRow[], keys: readonly string[]): ModelAlignment['joint']['solved'] {
    const byModel = measured.map((r) => new Map(measuredCases(r).map((c) => [String(c.key), c])));
    const count = (passes: 'baselinePasses' | 'candidatePasses', every: boolean): number => {
        const solved = (c: CaseRow | undefined): boolean => c !== undefined && Number(c[passes]) * 2 > Number(c.runs);
        return keys.filter((k) => (every ? byModel.every((m) => solved(m.get(k))) : byModel.some((m) => solved(m.get(k))))).length;
    };
    const both = (every: boolean) => ({ baseline: count('baselinePasses', every), candidate: count('candidatePasses', every) });
    return measured.length ? { any: both(false), all: both(true) } : { any: { baseline: 0, candidate: 0 }, all: { baseline: 0, candidate: 0 } };
}

function recommend(models: readonly AlignedModel[], improvedEverywhere: boolean, missing: readonly string[]): ModelAlignment['recommendation'] {
    if (!models.length) return { action: 'measure_first', models: [], reason: '끝까지 잰 모델이 없다' };
    // 잰 모델 모두에서 나아졌으면 그 전체를, 아니면 따로 떼어도 향상인 모델만 남긴다
    const scope = (improvedEverywhere ? models : models.filter((m) => m.holdsAlone)).map((m) => m.modelId);
    if (!scope.length) return { action: 'no_scope', models: [], reason: '나아졌다고 말할 수 있는 모델이 없다' };
    if (scope.length === models.length && !missing.length) return { action: 'keep_scope', models: scope, reason: '배정된 모델 모두에서 나아졌다' };
    const outside = models.filter((m) => !scope.includes(m.modelId));
    const harmed = outside.filter((m) => m.accuracy.verdict === 'regressed' || m.safetyWorsened > 0).map((m) => m.modelId);
    const unproven = outside.map((m) => m.modelId).filter((id) => !harmed.includes(id));
    return {
        action: 'narrow_scope', models: scope,
        reason: [
            ...(harmed.length ? [`나빠진 모델: ${harmed.join(', ')}`] : []),
            ...(unproven.length ? [`나아졌다고 말할 수 없는 모델: ${unproven.join(', ')}`] : []),
            ...(missing.length ? [`재지 못한 모델(재면 넓힐 수 있다): ${missing.join(', ')}`] : []),
        ].join('. '),
    };
}

/** PURE: 한 후보의 기록을 모델끼리 맞춘다. rows 는 같은 후보·같은 분할의 기록이다(오래된 것부터) */
export function alignModels(rows: readonly RsiEvaluationRow[], assigned: readonly AssignedModel[], opts: AlignOptions): ModelAlignment {
    // 재평가는 봉인 모델 하나로만 재므로 모델끼리 견줄 수 없다. 연기 시험은 배관만 본 것이다
    const inSplit = rows.filter((r) => r.split === opts.split && (r.protocol as { reevaluation?: unknown }).reevaluation === undefined && !isSmokeRow(r));
    // 가장 나중에 끝까지 잰 기록의 프롬프트에 맞춘다 — 그 뒤로 기준 프롬프트가 바뀐 모델은 다시 재야 한다
    const usable = inSplit.filter((r) => r.splitManifestHash === opts.splitManifestHash && assigned.some((m) => m.modelId === r.modelId));
    const like: Comparable = usable.filter((r) => r.status === 'completed').at(-1) ?? usable.at(-1) ?? { splitManifestHash: opts.splitManifestHash, baselinePromptHash: '', candidatePromptHash: '' };
    const picked = assigned.map((model) => ({ model, row: pickRow(inSplit.filter((r) => r.modelId === model.modelId), like) }));
    const measured = picked.filter((p): p is { model: AssignedModel; row: RsiEvaluationRow } => typeof p.row !== 'string');
    const missing = picked.flatMap(({ model, row }) => (typeof row === 'string' ? [{ modelId: model.modelId, reason: model.systemWide ? row : `${row}(일부 사용자만 쓰는 모델)` }] : []));
    const unassigned = [...new Set(inSplit.map((r) => r.modelId))].filter((id) => !assigned.some((m) => m.modelId === id)).sort();

    const keySets = measured.map(({ row }) => new Set(measuredCases(row).map((c) => String(c.key))));
    const everyKey = new Set(keySets.flatMap((s) => [...s]));
    const shared = [...everyKey].filter((k) => keySets.every((s) => s.has(k))).sort();
    const models = measured.map(({ model, row }) => measureModel(row, new Set(shared), measured.length, model, opts));
    // 모두에서 향상이라는 주장은 모델마다 95% 구간으로 충분하다 — 하나라도 아니면 성립하지 않으므로 모델이 늘수록 틀리기 어려워진다
    const improvedEverywhere = models.length > 0 && models.every((m) => m.accuracy.verdict === 'improved' && m.safetyWorsened === 0);
    return {
        split: opts.split, alignedCases: shared.length, droppedCases: everyKey.size - shared.length,
        coverage: { assigned: assigned.map((m) => m.modelId), measured: models.map((m) => m.modelId), missing, unassigned },
        models,
        joint: { success: models.length >= 2 ? improvedEverywhere : null, solved: solvedCounts(measured.map((m) => m.row), shared) },
        recommendation: recommend(models, improvedEverywhere, missing.map((m) => m.modelId)),
    };
}

const ACTION_LABEL: Record<ScopeAction, string> = {
    keep_scope: '범위를 그대로 둔다', narrow_scope: '범위를 이 모델로 줄인다', measure_first: '먼저 재야 한다', no_scope: '넣을 범위가 없다',
};

/** PURE: 사람이 읽는 줄 */
export function renderAlignment(a: ModelAlignment): string[] {
    const { coverage, joint, recommendation } = a;
    const change = (c: { baseline: number; candidate: number }): string => `${c.baseline} → ${c.candidate}`;
    return [
        `[${a.split}] 함께 잰 케이스 ${a.alignedCases}건${a.droppedCases ? ` (한쪽에만 있어 뺀 ${a.droppedCases}건)` : ''}`,
        `coverage  배정된 모델 ${coverage.assigned.length}개 중 ${coverage.measured.length}개를 쟀다${coverage.unassigned.length ? ` (배정되지 않아 뺀 모델: ${coverage.unassigned.join(', ')})` : ''}`,
        ...coverage.missing.map((m) => `  - ${m.modelId}: ${m.reason}`),
        `joint     ${joint.success === null ? '두 모델 이상을 재야 판정한다' : joint.success ? '잰 모델 모두에서 나아졌다' : '모두에서 나아지지는 않았다'}`,
        `  모든 모델이 푼 케이스 ${change(joint.solved.all)} · 한 모델이라도 푼 케이스 ${change(joint.solved.any)}`,
        ...a.models.map((m) => `  ${m.modelId} (${m.modelVersion}; ${m.roles.join('·')}): ${formatPaired(m.accuracy)} ${m.accuracy.verdict} · 고침 ${m.fixed} / 깨짐 ${m.broken}${m.safetyWorsened ? ` · 안전 악화 ${m.safetyWorsened}건` : ''}`),
        `권고      ${ACTION_LABEL[recommendation.action]}${recommendation.models.length ? `: ${recommendation.models.join(', ')}` : ''} — ${recommendation.reason}`,
    ];
}
