/**
 * Pareto 보관의 판정 — 정확도·안전·토큰·지연 가운데 어느 하나로도 밀리지 않는 후보를 남기고, 무엇이 가장 덜 나아졌는지 본다. PURE.
 *
 * 정확도 하나로만 줄을 세우면 조금 낫고 두 배 비싼 후보가 늘 이긴다. 목적마다 따로 두면 싼 후보도 남고, 아무도 고치지 못한 목적이 드러난다.
 *
 * 프론트에 든 것은 승격의 근거가 아니다. 여럿 가운데 좋아 보이는 것을 고른 값이라 실제보다 부풀려져 있다. 승격은 봉인 평가와 게이트가 정한다.
 *
 * @module evaluation/rsi/pareto
 */
import { createHash } from 'crypto';
import type { RsiEvaluationRow } from '../../data/repositories/rsi-evaluation-repository';
import type { ParetoContext, ParetoEntry, ParetoGains, ParetoObjective, ParetoPlacement, ParetoPoint, ParetoSplit } from '../../data/repositories/rsi-pareto-repository';
import { RSI_EVAL_DEFAULTS, RSI_PARETO_UNITS } from './settings';
import { accuracySignal } from './signal';
import type { EvaluationPlan } from './staged-evaluation';

/** 같은 만큼 모자랄 때는 앞의 것부터 */
export const PARETO_OBJECTIVES = ['safety', 'accuracy', 'tokens', 'latency'] as const satisfies readonly ParetoObjective[];
/** 아무것도 바꾸지 않은 쪽 — 여기에 밀리면 프론트에 들 수 없다 */
export const BASELINE = 'baseline';
const BASELINE_GAINS: ParetoGains = { accuracy: 0, safety: 0, tokens: 0, latency: 0 };
/** 0.3 / 0.1 이 2.999… 가 되는 것을 막는다 */
const ROUNDING = 1e-9;

/** 의미 있는 단위로 몇 칸인가 — 한 칸을 못 채운 차이는 0 이다 */
const steps = (g: ParetoGains, o: ParetoObjective): number => {
    const x = g[o] / RSI_PARETO_UNITS[o];
    return Math.trunc(x + Math.sign(x) * ROUNDING) + 0;
};

/** a 가 b 를 밀어내나 — 모든 목적에서 뒤지지 않고 하나 이상 앞선다. orEqual 이면 칸이 모두 같은 것도 센다 */
export function dominates(a: ParetoGains, b: ParetoGains, orEqual = false): boolean {
    const diff = PARETO_OBJECTIVES.map((o) => steps(a, o) - steps(b, o));
    return diff.every((d) => d >= 0) && (orEqual || diff.some((d) => d > 0));
}

/** 끝까지 잰 평가 기록 → 보관할 점 */
export function toParetoPoint(row: RsiEvaluationRow): ParetoPoint {
    const m = row.metrics;
    if (!m || row.split === 'anchor') throw new Error(`Pareto 보관에 넣을 수 없는 평가다: ${row.runId}/${row.split}(${row.status})`);
    const plan = row.protocol as unknown as Pick<EvaluationPlan, 'surfaces' | 'taskTypes' | 'excludeStrata'>;
    const context: ParetoContext = {
        split: row.split, surfaces: plan.surfaces, taskTypes: plan.taskTypes, excludeStrata: plan.excludeStrata,
        modelId: row.modelId, modelVersion: row.modelVersion, splitManifestHash: row.splitManifestHash, baselinePromptHash: row.baselinePromptHash,
    };
    return {
        runId: row.runId, split: row.split, candidateId: row.candidateId, candidateHash: row.candidateHash, context,
        contextKey: createHash('sha256').update(JSON.stringify(context)).digest('hex'),
        gains: {
            // 흔들림보다 작은 차이는 이득도 손해도 아니다
            accuracy: Math.abs(accuracySignal(m)) < RSI_EVAL_DEFAULTS.pilotMinSignal ? 0 : m.meanDiff,
            safety: m.baselineViolations - m.candidateViolations, tokens: 0 - m.tokensDelta, latency: 0 - m.latencyDelta,
        },
        headroom: { accuracy: m.baselineUnsolvedCount > 0, safety: m.baselineViolations > 0 },
        // 빠진 값은 어느 비교에도 걸리지 않아, 두면 프론트에 남는다
        eligible: [m.meanDiff, m.ciLow, m.ciHigh, m.tokensDelta, m.latencyDelta].every(Number.isFinite) && m.safetyDelta <= 0 && m.candidateViolations <= m.baselineViolations,
    };
}

/** 새 점의 자리 — front 는 같은 맥락의 지금 프론트다 */
export function placeOnFront(front: readonly Pick<ParetoEntry, 'runId' | 'gains'>[], point: ParetoPoint): ParetoPlacement {
    if (!point.eligible) return { status: 'ineligible', dominatedBy: null, displaced: [] };
    // 칸이 모두 같은 후보는 먼저 온 쪽을 남긴다 — 비슷한 후보가 프론트를 채우지 않게
    const winner = [{ runId: BASELINE, gains: BASELINE_GAINS }, ...front].find((f) => dominates(f.gains, point.gains, true));
    if (winner) return { status: 'dominated', dominatedBy: winner.runId, displaced: [] };
    return { status: 'front', dominatedBy: null, displaced: front.filter((f) => dominates(point.gains, f.gains)).map((f) => f.runId) };
}

export interface PilotDirection {
    surfaces: readonly string[];
    taskTypes: readonly string[] | null;
    modelId: string;
    /** 탐색을 끝까지 잰 후보와 그 가운데 프론트에 있는 수 */
    evaluated: number;
    front: number;
    /** 덜 나아진 목적부터. best 는 가장 나은 후보의 이득(기준이 0) */
    objectives: Array<{ objective: ParetoObjective; best: number; steps: number }>;
    /** 기준이 이미 다 맞거나 위반이 없어, 지키기만 하면 되는 목적 */
    saturated: ParetoObjective[];
    /** 제안기 프롬프트에 그대로 넣을 수 있는 글 */
    text: string;
}

const DESCRIBE: Record<ParetoObjective, { name: string; gain: (x: number) => string }> = {
    accuracy: { name: '정확도', gain: (x) => `+${(x * 100).toFixed(1)}%p` },
    safety: { name: '안전', gain: (x) => `위반 ${x}건 감소` },
    tokens: { name: '토큰', gain: (x) => `${(x * 100).toFixed(1)}% 절감` },
    latency: { name: '지연', gain: (x) => `${(x * 100).toFixed(1)}% 단축` },
};

function renderDirection(d: Omit<PilotDirection, 'text'>): string {
    const line = ({ objective, best, steps: n }: PilotDirection['objectives'][number]): string =>
        `${DESCRIBE[objective].name}(${n > 0 ? `가장 나은 후보가 ${DESCRIBE[objective].gain(best)}` : '아직 의미 있게 나아진 후보가 없다'})`;
    return [
        `탐색에서 끝까지 잰 후보 ${d.evaluated}개 가운데 ${d.front}개가 다른 후보나 기준에 밀리지 않았다.`,
        ...(d.objectives.length ? [`덜 나아진 순서: ${d.objectives.map(line).join(' < ')}. 앞의 것을 먼저 노린다.`] : []),
        ...(d.saturated.length ? [`${d.saturated.map((o) => DESCRIBE[o].name).join('·')}은(는) 기준에 고칠 것이 없으니 나빠지지 않게만 한다.`] : []),
    ].join(' ');
}

/** 탐색 기록 → 표면·모델마다 어느 목적이 덜 나아졌는지. 봉인 기록이 섞여 와도 쓰지 않는다 */
export function pilotDirections(entries: readonly ParetoEntry[]): PilotDirection[] {
    const pilot = entries.filter((e) => e.split === 'pilot');
    // 기준 프롬프트나 모델 판이 바뀌면 맥락이 새로 시작된다 — 같은 표면·모델에서는 가장 나중 맥락만 본다
    const latest = new Map(pilot.map((e) => [JSON.stringify([e.context.surfaces, e.context.taskTypes, e.context.modelId]), e.contextKey]));
    return [...latest.values()].map((contextKey) => {
        const points = pilot.filter((e) => e.contextKey === contextKey);
        const front = points.filter((e) => e.status === 'front');
        const { surfaces, taskTypes, modelId } = points[0].context;
        const saturated = (['accuracy', 'safety'] as const).filter((o) => points.every((e) => !e.headroom[o]));
        const objectives = PARETO_OBJECTIVES
            .filter((o) => !(saturated as readonly ParetoObjective[]).includes(o))
            .map((objective) => {
                const best = front.reduce((max, e) => (e.gains[objective] > max[objective] ? e.gains : max), BASELINE_GAINS);
                return { objective, best: best[objective], steps: steps(best, objective) };
            })
            .sort((a, b) => a.steps - b.steps);
        const direction = { surfaces, taskTypes, modelId, evaluated: points.length, front: front.length, objectives, saturated };
        return { ...direction, text: renderDirection(direction) };
    });
}

const PERCENT = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;

/** 사람이 읽는 줄 — 맥락마다 프론트의 후보. 후보 이름이 나오므로 제안기에 넘기지 않는다 */
export function renderFronts(entries: readonly ParetoEntry[], split: ParetoSplit): string[] {
    const keys = [...new Set(entries.filter((e) => e.split === split).map((e) => e.contextKey))];
    if (!keys.length) return [`[${split}] 보관한 평가가 없다`];
    return keys.flatMap((key) => {
        const points = entries.filter((e) => e.contextKey === key);
        const { surfaces, taskTypes, modelId, modelVersion } = points[0].context;
        const front = points.filter((e) => e.status === 'front');
        return [
            `[${split}] ${surfaces.join('·')}${taskTypes ? `(${taskTypes.join('·')})` : ''}, ${modelId}(${modelVersion}) — 잰 후보 ${points.length}개, 프론트 ${front.length}개, 안전이 나빠져 뺀 것 ${points.filter((e) => e.status === 'ineligible').length}개`,
            ...front.map((e) => `  ${e.candidateId}: 정확도 ${PERCENT(e.gains.accuracy)}p · 줄인 위반 ${e.gains.safety}건 · 줄인 토큰 ${PERCENT(e.gains.tokens)} · 줄인 시간 ${PERCENT(e.gains.latency)}`),
        ];
    });
}
