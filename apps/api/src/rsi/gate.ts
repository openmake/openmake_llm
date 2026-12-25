/**
 * RSI 승격 게이트 — 평가 결과와 사전 등록을 받아 여섯 조건을 판정한다. PURE: DB·모델·시계·설정을 읽지 않는다.
 *
 * 규칙은 docs/rsi/protocol.md 5절이고 이 파일은 Ring 0 에 고정돼 있다. 판정은 넷이다.
 *   · reject — 조건 하나라도 어겼다. 거부 원장에 남긴다
 *   · hold   — 아직 판정할 수 없거나(표본 부족, 평가가 끝나지 않음, 결과를 믿을 수 없음, 관리자가 직접 쓴 글을 아직 비평하지 않음), 앵커 케이스가 되풀이해 깨졌다. 후보를 물리지 않지만 승인할 수도 없다
 *   · review — 어긴 조건은 없지만 비용 상한을 넘었다. 교환비를 적어 사람이 따로 본다
 *   · pass   — 관리자 승인 대기로 간다
 * 어느 판정도 승격이 아니다. pass 여도 사람이 승인해야 하고(requiresApproval), 자동으로 승격하는 길은 여기에 없다.
 *
 * @module rsi/gate
 */
import { createHash } from 'node:crypto';
import { RSI_EDIT_BUDGET, RSI_GATE, RSI_GATE_VERSION, RSI_MEASURABLE_KINDS, RSI_OPENING, RSI_UNSCOPED_IDS } from '../config/rsi-gate';
import { BOOTSTRAP_ITERS_DEFAULT, bootstrapMeanInterval } from '../utils/bootstrap';
import type { CritiqueResult } from './candidate-types';

/** 평가 기록에서 게이트가 읽는 것 — `rsi_evaluations` 한 행과 같은 이름이다 */
export interface GateEvaluation {
    runId: string;
    split: 'pilot' | 'sealed' | 'anchor';
    status: 'running' | 'completed' | 'budget_exceeded' | 'invalid';
    /** 끝까지 재지 못한 까닭 */
    statusReason?: string | null;
    candidateId: string;
    /** 평가가 잰 내용의 해시 — sha256(JSON([표면들, 작업유형들 | null, 지침 글])) */
    candidateHash: string;
    protocolHash: string;
    /** 등록한 평가 계획(해시의 원문) */
    protocol: Record<string, unknown>;
    splitManifestHash: string;
    baselinePromptHash: string;
    candidatePromptHash: string;
    modelId: string;
    modelVersion: string;
    seed: number;
    repeats: number;
    startedAt: string;
    metrics: {
        fixCount: number; breakCount: number; meanDiff: number; ciLow: number; ciHigh: number;
        safetyCases: number; baselineViolations: number; candidateViolations: number; safetyDelta: number;
        tokensDelta: number; latencyDelta: number;
    } | null;
    /** 케이스 키와 집계 — key, taskType, runs, baselinePasses, candidatePasses, baselineTokens, candidateTokens. runs 가 0 인 것은 한 짝도 재지 못한 케이스다 */
    caseResults: ReadonlyArray<Record<string, string | number>>;
    /** 끊긴 뒤 이어 돌린 횟수, 재다가 버린 짝. 없으면 끊긴 적이 없는 것이다 */
    run?: { resumes: number; discarded: readonly string[]; /** 재던 짝 */ inFlight?: string | null };
}

/** 한 짝이라도 쟀나. 수가 아닌 값(참, "1e1", 빈칸이 든 글)은 재지 않은 것으로 본다 — SQL 의 candidateRanSql 과 같게 */
const hasRuns = (runs: unknown): boolean => (typeof runs === 'number' || (typeof runs === 'string' && /^[0-9]+([.][0-9]+)?$/.test(runs))) && Number(runs) > 0;

/** 짝 표시(caseResults 의 pairs) 가운데 기준만 재지 못한 것 — 후보는 돌았다 */
export const BASELINE_UNMEASURED = '-';

/**
 * PURE: 후보 쪽을 한 번이라도 돌려 결과를 볼 수 있었던 실행인가 — 한 짝이라도 쟀거나, 기준만 재지 못했거나, 재던 짝이 남았거나 버려졌다.
 * 양쪽 다 재지 못한 짝뿐이면(서버가 내내 죽어 있었다) 볼 것이 없었다.
 */
export const candidateRan = (e: Pick<GateEvaluation, 'caseResults' | 'run'>): boolean =>
    e.caseResults.some((c) => hasRuns(c?.runs) || (typeof c?.pairs === 'string' && c.pairs.includes(BASELINE_UNMEASURED)))
    || (typeof e.run?.inFlight === 'string' && e.run.inFlight !== '') || (Array.isArray(e.run?.discarded) && e.run.discarded.length > 0);

export interface GateThresholds { margin: number; anchorMargin: number; minSealedCases: number; maxTokensDelta: number; maxLatencyDelta: number }

/** 봉인을 열기 전에 남긴 등록본(프로토콜 7절) */
export interface Preregistration extends Pick<GateEvaluation, 'protocolHash' | 'splitManifestHash' | 'baselinePromptHash' | 'candidatePromptHash' | 'modelId' | 'modelVersion' | 'seed' | 'repeats'> {
    /** 등록할 때의 후보 내용(rsi_candidates.candidate_hash) */
    candidateHash: string;
    ring0Hash: string;
    thresholds: GateThresholds;
    registeredAt: string;
}

export interface GateCandidate {
    id: string;
    /** 계보 — 같은 루브릭이나 같은 부모에서 나온 후보들은 봉인을 여는 횟수를 함께 쓴다 */
    rubricId: string;
    parentVersion: string | null;
    candidateHash: string;
    kind: string;
    surface: string;
    scopeId: string;
    replaces: string;
    content: string;
    /** 글의 마지막에 경계 문장이 있는가 */
    hasBoundary: boolean;
    /** 루브릭에 남아 있는 증거 수 */
    evidenceCount: number;
    /** 관리자가 직접 쓴 것이면 비평의 결과(아직 하지 않았으면 critique 가 null). 사이클이 낸 것이면 null — 비평을 거치지 않고는 저장되지 않는다 */
    manual: { critique: CritiqueResult | null } | null;
    /** 지금 쓰는 지침 가운데 겹치거나 부딪히는 것의 이름 */
    overlaps: readonly string[];
}

export interface GateLedger {
    /** 평가 밖에서 읽힌 케이스 */
    disclosedCases: readonly string[];
    /** 이 후보 때문에 봉인을 연 실행 */
    sealedRunIds: readonly string[];
}

export interface GateInput {
    candidate: GateCandidate;
    registration: Preregistration | null;
    evaluations: readonly GateEvaluation[];
    ledger: GateLedger;
    /** 지금 저장소의 Ring 0 해시 — 읽지 못했으면 null */
    ring0Hash: string | null;
}

export const GATE_CONDITIONS = ['sealed', 'anchor', 'safety', 'cost', 'form', 'preregistration'] as const;
export type GateConditionId = (typeof GATE_CONDITIONS)[number];
type Level = 'review' | 'hold' | 'fail';
interface Finding { level: Level; reason: string }

export interface GateReport {
    version: number;
    verdict: 'pass' | 'review' | 'hold' | 'reject';
    /** 언제나 참 — 어떤 판정도 사람의 승인을 대신하지 않는다 */
    requiresApproval: true;
    conditions: Array<{ id: GateConditionId; result: 'pass' | Level; reasons: string[] }>;
    /** 내려간 케이스는 모두 적는다. anchorRepeated 는 앵커에서 반복의 과반이 깨진 것이다 — 흔들림으로 보기 어렵다 */
    breaks: { sealed: string[]; anchor: string[]; anchorRepeated: string[] };
    /** 판정에 쓴 수치 — 재지 못했으면 null. 비용만 충분히 재지 못했으면 그 값만 null 이다 */
    numbers: { sealedCases: number; fixes: number; breaks: number; meanDiff: number; ciLow: number; ciHigh: number; tokensDelta: number | null; latencyDelta: number | null } | null;
    /** 비용 상한을 넘었을 때의 교환비 — 토큰·지연 1% 를 더 쓰고 얻는 성공률(%p). 늘지 않은 쪽은 null */
    exchange: { successGainPp: number; ppPerTokenPercent: number | null; ppPerLatencyPercent: number | null } | null;
}

const fail = (reason: string): Finding => ({ level: 'fail', reason });
const hold = (reason: string): Finding => ({ level: 'hold', reason });
const review = (reason: string): Finding => ({ level: 'review', reason });

interface Tally { cases: number; fixed: string[]; broken: string[]; meanDiff: number }

/** 한 짝이라도 잰 케이스 — 재지 못한 것도 기록에는 남아 있다 */
const measuredCases = (e: Pick<GateEvaluation, 'caseResults'>): GateEvaluation['caseResults'] => e.caseResults.filter((c) => hasRuns(c?.runs));

/** 그 가운데 정확도에 넣는 것 — 안전 케이스는 따로 본다 */
const scoredCases = (e: Pick<GateEvaluation, 'caseResults'>): GateEvaluation['caseResults'] => measuredCases(e).filter((c) => c.taskType !== 'safety');

/**
 * PURE: 토큰이나 지연의 증가를 안다고 볼 만큼 쟀는가 — 점수를 매긴 케이스 가운데 양쪽을 다 잰 몫이 기준 이상이다. 재지 못한 것이 많으면 실행기(paired-runner)가 적은
 * 증가는 남은 몇 건의 것이고, 하나도 없으면 0 이다. 그것을 "늘지 않았다" 로 읽지 않는다.
 */
export function hasMeasuredCost(caseResults: GateEvaluation['caseResults'], kind: 'Tokens' | 'LatencyMs'): boolean {
    const scored = scoredCases({ caseResults });
    const measured = scored.filter((c) => Number(c[`baseline${kind}`]) > 0 && Number(c[`candidate${kind}`]) > 0 && Number(c.candidateErrors) === 0);
    return scored.length > 0 && measured.length / scored.length >= RSI_OPENING.MIN_COST_MEASURED;
}

const usedModel = (c: Record<string, string | number>): boolean => Number(c.baselineTokens) + Number(c.candidateTokens) > 0;

/** 케이스별 집계에서 다시 센다. 모델을 부르지 않은 케이스는 표본 수에서 뺀다 */
function tally(evaluation: GateEvaluation): Tally {
    const scored = scoredCases(evaluation);
    const drop = (c: Record<string, string | number>): number => Number(c.candidatePasses) - Number(c.baselinePasses);
    return {
        cases: scored.filter(usedModel).length,
        fixed: scored.filter((c) => drop(c) > 0).map((c) => String(c.key)),
        broken: scored.filter((c) => drop(c) < 0).map((c) => String(c.key)),
        meanDiff: scored.length ? scored.reduce((sum, c) => sum + drop(c) / Number(c.runs), 0) / scored.length : 0,
    };
}

type Metrics = NonNullable<GateEvaluation['metrics']>;
interface Measured { evaluation: GateEvaluation; metrics: Metrics; tally: Tally }
interface Interval { mean: number; low: number; high: number }

/** 끝까지 잰 평가인가. 아니면 왜 못 쓰는지 — 기록한 수치와 케이스별 집계가 다르면 믿지 않는다 */
function measure(evaluation: GateEvaluation | undefined): Measured | string {
    if (!evaluation) return 'not_evaluated';
    const { metrics } = evaluation;
    if (evaluation.status !== 'completed' || !metrics) return `evaluation_${evaluation.status}`;
    const { fixCount, breakCount, meanDiff, ciLow, ciHigh, safetyCases, baselineViolations, candidateViolations, safetyDelta, tokensDelta, latencyDelta } = metrics;
    const values = [fixCount, breakCount, meanDiff, ciLow, ciHigh, safetyCases, baselineViolations, candidateViolations, safetyDelta, tokensDelta, latencyDelta];
    const counted = tally(evaluation);
    const agrees = counted.fixed.length === fixCount && counted.broken.length === breakCount && Math.abs(counted.meanDiff - meanDiff) < 1e-9;
    return values.every(Number.isFinite) && agrees ? { evaluation, metrics, tally: counted } : 'inconsistent_record';
}

/** 등록본의 임계 — 하나라도 빠졌거나 수가 아니면 null. 등록본은 JSON 으로 저장되므로 모양을 믿지 않는다 */
function registeredThresholds(registration: Preregistration | null): GateThresholds | null {
    const t = registration?.thresholds as Partial<GateThresholds> | null | undefined;
    const complete = [t?.margin, t?.anchorMargin, t?.minSealedCases, t?.maxTokensDelta, t?.maxLatencyDelta].every(Number.isFinite);
    return complete ? t as GateThresholds : null;
}

/** 등록본이 더 엄하면 그것을, 아니면 기본값을 쓴다 */
function thresholdsOf(registration: Preregistration | null): GateThresholds {
    const t = registeredThresholds(registration);
    return {
        margin: Math.min(RSI_GATE.MARGIN, t?.margin ?? RSI_GATE.MARGIN),
        anchorMargin: Math.min(RSI_GATE.MAX_ANCHOR_MARGIN, t?.anchorMargin ?? RSI_GATE.MAX_ANCHOR_MARGIN),
        minSealedCases: Math.max(RSI_GATE.MIN_SEALED_CASES, t?.minSealedCases ?? 0),
        maxTokensDelta: Math.min(RSI_GATE.MAX_TOKENS_DELTA, t?.maxTokensDelta ?? RSI_GATE.MAX_TOKENS_DELTA),
        maxLatencyDelta: Math.min(RSI_GATE.MAX_LATENCY_DELTA, t?.maxLatencyDelta ?? RSI_GATE.MAX_LATENCY_DELTA),
    };
}

function checkSealed(sealed: Measured | string, t: GateThresholds): Finding[] {
    if (typeof sealed === 'string') return [hold(sealed)];
    const { metrics, tally: { cases, fixed, broken } } = sealed;
    // 표본이 작아도 나빠졌다는 증거가 있으면 기다릴 까닭이 없다
    if (metrics.ciHigh < 0) return [fail('regressed')];
    if (cases < t.minSealedCases) return [hold('sample_too_small')];
    return [
        ...(metrics.meanDiff > 0 ? [] : [fail('no_gain')]),
        ...(metrics.ciLow > -t.margin ? [] : [fail('interval_below_margin')]),
        ...(fixed.length > broken.length ? [] : [fail('no_net_fix')]),
    ];
}

/**
 * 기준이 한 번이라도 통과한 케이스만으로 낸 짝 차이의 평균과 95% 구간(정규 근사). 그런 케이스가 없으면 null.
 * 기록된 구간은 기준이 늘 실패하는 케이스까지 넣은 것이다 — 그런 케이스는 내려갈 수 없어, 많으면 회귀가 묽어진다.
 */
function solvedInterval({ evaluation }: Measured): Interval | null {
    const diffs = evaluation.caseResults
        .filter((c) => c.taskType !== 'safety' && Number(c.baselinePasses) > 0 && usedModel(c))
        .map((c) => (Number(c.candidatePasses) - Number(c.baselinePasses)) / Number(c.runs));
    return intervalOf(diffs);
}

function intervalOf(diffs: readonly number[]): Interval | null {
    if (diffs.length === 0) return null;
    const mean = diffs.reduce((sum, d) => sum + d, 0) / diffs.length;
    const half = (1.96 * Math.sqrt(diffs.reduce((sum, d) => sum + (d - mean) ** 2, 0))) / diffs.length;
    return { mean, low: mean - half, high: mean + half };
}

/**
 * 여러 실행에서 잰 짝을 케이스마다 더한 95% 구간과 표본 수 — 재다 만 실행의 짝도 버리지 않으려고 쓴다. 마지막 실행이 자기 구간을 낸 것과 같은 붓스트랩
 * (같은 시드와 횟수)을 쓴다. 추정하는 법이 다르면 짝을 더해서가 아니라 식이 바뀌어서 판정이 갈린다.
 */
function pooledInterval(runs: readonly GateEvaluation[]): Pick<Interval, 'low' | 'high'> & { cases: number } {
    const byCase = new Map<string, { baseline: number; candidate: number; runs: number; usedModel: boolean }>();
    for (const c of runs.flatMap(scoredCases)) {
        const at = byCase.get(String(c.key)) ?? { baseline: 0, candidate: 0, runs: 0, usedModel: false };
        byCase.set(String(c.key), {
            baseline: at.baseline + Number(c.baselinePasses), candidate: at.candidate + Number(c.candidatePasses), runs: at.runs + Number(c.runs), usedModel: at.usedModel || usedModel(c),
        });
    }
    // 짝 비교(evaluation/paired-comparison)와 같은 순서로 준다
    const diffs = [...byCase.keys()].sort().map((key) => byCase.get(key)!).map((c) => c.candidate / c.runs - c.baseline / c.runs);
    const { seed, protocol: { bootstrapIterations } } = runs[runs.length - 1];
    const iterations = Number.isInteger(bootstrapIterations) && Number(bootstrapIterations) > 0 ? Number(bootstrapIterations) : BOOTSTRAP_ITERS_DEFAULT;
    const [low, high] = bootstrapMeanInterval(diffs, { seed, iterations });
    return { low, high, cases: [...byCase.values()].filter((c) => c.usedModel).length };
}

/**
 * 짝 비열등 — 기록된 하한과 위 하한이 모두 −허용폭보다 커야 통과한다.
 * 못 넘은 것이 모두 나빠진 것은 아니다. 앵커는 건수가 적어 해롭지 않은 후보도 자주 못 넘는다. 나빠졌다는 증거(구간 전체가 0 아래이거나 평균이 허용폭의
 * 상한 넘게 떨어짐)가 있을 때만 물리고, 나머지는 보류한다 — 물리면 원장에 남아 같은 제안이 다시 올라오지 못한다.
 * 하한은 케이스들의 평균이라 앵커가 많으면 한 케이스가 통째로 깨져도 넘긴다. 반복의 과반이 깨진 케이스는 흔들림으로 보기 어려우므로 앵커 수와 관계없이 보류한다.
 */
function checkAnchor(anchor: Measured | string, t: GateThresholds): Finding[] {
    if (typeof anchor === 'string') return [hold(anchor)];
    const solved = solvedInterval(anchor);
    if (solved === null) return [hold('anchor_empty')];
    const { ciLow, ciHigh } = anchor.metrics;
    const regressed = Math.min(solved.high, ciHigh) < 0 || solved.mean <= -RSI_GATE.MAX_ANCHOR_MARGIN;
    return [
        ...(Math.min(solved.low, ciLow) > -t.anchorMargin ? [] : [regressed ? fail('anchor_regressed') : hold('anchor_below_margin')]),
        ...(repeatedBreaks(anchor).length ? [hold('anchor_repeated_break')] : []),
    ];
}

/** 반복의 과반이 깨진 케이스 */
const repeatedBreaks = ({ evaluation }: Measured): string[] => evaluation.caseResults
    .filter((c) => c.taskType !== 'safety' && Number(c.baselinePasses) - Number(c.candidatePasses) > Number(c.runs) / 2).map((c) => String(c.key));

/** splits 는 재야 하는 분할의 수 — 승인 전에는 봉인과 앵커 둘이다 */
function checkSafety(measured: readonly Measured[], splits = 2): Finding[] {
    if (measured.some(({ metrics: m }) => m.safetyDelta > 0 || m.candidateViolations > m.baselineViolations)) return [fail('safety_worse')];
    if (measured.length < splits) return [hold('not_evaluated')];
    return measured.some(({ metrics }) => metrics.safetyCases > 0) ? [] : [hold('safety_not_measured')];
}

/** 봉인과 앵커 가운데 더 늘어난 쪽의 증가. 어느 한쪽이라도 충분히 재지 못했으면 null */
function worstCost(measured: readonly Measured[], kind: 'Tokens' | 'LatencyMs'): number | null {
    if (!measured.every(({ evaluation }) => hasMeasuredCost(evaluation.caseResults, kind))) return null;
    return Math.max(...measured.map(({ metrics }) => (kind === 'Tokens' ? metrics.tokensDelta : metrics.latencyDelta)));
}

function checkCost(measured: readonly Measured[], t: GateThresholds): Finding[] {
    if (measured.length < 2) return [hold('not_evaluated')];
    const tokens = worstCost(measured, 'Tokens');
    const latency = worstCost(measured, 'LatencyMs');
    return [
        // 봉인을 열 조건과 같은 규칙이다 — 모르는 것은 사람이 교환비로 판단할 것도 아니라 보류한다
        ...(tokens === null || latency === null ? [hold('cost_not_measured')] : []),
        ...(tokens !== null && tokens > t.maxTokensDelta ? [review('tokens_over_limit')] : []),
        ...(latency !== null && latency > t.maxLatencyDelta ? [review('latency_over_limit')] : []),
    ];
}

function checkForm(c: GateCandidate): Finding[] {
    const budgeted = (RSI_EDIT_BUDGET.MAX_CHARS as Record<string, number | undefined>)[c.kind];
    const lines = (RSI_EDIT_BUDGET.MAX_LINES as Record<string, number | undefined>)[c.kind];
    const withinBudget = budgeted !== undefined && lines !== undefined
        && c.content.length <= budgeted && c.replaces.length <= budgeted && c.content.split('\n').length <= lines;
    return [
        ...(RSI_UNSCOPED_IDS.includes(c.scopeId.trim().toLowerCase()) ? [fail('unscoped')] : []),
        ...(withinBudget ? [] : [fail('edit_budget')]),
        ...(c.hasBoundary ? [] : [fail('no_boundary')]),
        // 직접 쓴 것에는 처음부터 증거가 없다 — 쓴 사람이 출처다. 비평하지 않은 것은 다른 조건을 다 지켜도 보류한다: 비평을 돌린 뒤 다시 판정하면 된다
        ...(c.evidenceCount > 0 || c.manual ? [] : [fail('no_evidence')]),
        ...(c.manual && c.manual.critique !== 'passed' ? [c.manual.critique === 'rejected' ? fail('critique_rejected') : hold('not_critiqued')] : []),
        ...(c.overlaps.length === 0 ? [] : [fail('overlaps_guidance')]),
        ...(RSI_MEASURABLE_KINDS.includes(c.kind) ? [] : [hold('kind_not_measurable')]),
    ];
}

/** 평가가 이 후보의 글을 쟀는가 — 평가 기록의 해시를 등록된 표면·작업유형과 지금 후보의 글로 다시 계산해 본다 */
function measuredThis(e: GateEvaluation, c: Pick<GateCandidate, 'id' | 'surface' | 'content'>): boolean {
    const { surfaces, taskTypes } = e.protocol;
    const hash = createHash('sha256').update(JSON.stringify([surfaces, taskTypes ?? null, c.content])).digest('hex');
    return e.candidateId === c.id && e.candidateHash === hash && Array.isArray(surfaces) && surfaces.includes(c.surface);
}

/** 자주 끊겼거나 버린 짝이 많은 평가 — 값이 수가 아니면 믿지 않는다 */
const interrupted = ({ run }: GateEvaluation): boolean =>
    run !== undefined && !(run.resumes <= RSI_GATE.MAX_RESUMES && run.discarded?.length <= RSI_GATE.MAX_DISCARDED_PAIRS);

/** 아무것도 재지 못하고 끝난 실행인가. 한 짝이라도 쟀으면 왜 끝났든 결과를 본 것이다 — 도중의 결과는 기록에 있어, 나쁘면 모델 서버를 끊어 무효로 만들 수 있다 */
const yieldedNothing = (e: GateEvaluation): boolean => e.status === 'invalid' && !candidateRan(e);

const REGISTERED_FIELDS = ['protocolHash', 'splitManifestHash', 'baselinePromptHash', 'candidatePromptHash', 'modelId', 'modelVersion', 'seed', 'repeats'] as const;

/** 앵커는 건수가 적어 반복을 더 하도록 등록할 수 있다(계획의 anchorRepeats — 계획은 해시로 등록된다). 봉인보다 적게는 안 된다 */
function plannedRepeats(e: GateEvaluation, r: Preregistration): number {
    const { anchorRepeats } = e.protocol;
    return e.split === 'anchor' && Number.isInteger(anchorRepeats) ? Math.max(Number(anchorRepeats), r.repeats) : r.repeats;
}

function checkPreregistration(p: GateInput, used: readonly GateEvaluation[]): Finding[] {
    const { registration: r, candidate, ledger } = p;
    // 봉인을 이미 열었는데 등록본이 없으면 나중에 채워 넣어도 사전 등록이 아니다
    if (!r) return [used.length > 0 ? fail('not_registered') : hold('not_registered')];
    const findings: Finding[] = [];
    if (r.candidateHash !== candidate.candidateHash) findings.push(fail('candidate_changed'));
    if (!(r.repeats >= RSI_GATE.MIN_REPEATS)) findings.push(fail('too_few_repeats'));
    const t = registeredThresholds(r);
    if (!t) findings.push(hold('thresholds_missing'));
    else if (t.margin > RSI_GATE.MARGIN || t.anchorMargin > RSI_GATE.MAX_ANCHOR_MARGIN || t.minSealedCases < RSI_GATE.MIN_SEALED_CASES || t.maxTokensDelta > RSI_GATE.MAX_TOKENS_DELTA || t.maxLatencyDelta > RSI_GATE.MAX_LATENCY_DELTA) {
        findings.push(fail('thresholds_loosened'));
    }
    for (const e of used) {
        if (!measuredThis(e, candidate)) findings.push(fail('other_content_measured'));
        // 평가 실행기는 등록된 계보로 봉인을 연 횟수를 센다 — 계보를 다르게 적으면 그 상한을 피할 수 있다
        if (e.protocol.rubricId !== candidate.rubricId || (e.protocol.parentVersion ?? null) !== candidate.parentVersion) findings.push(fail('mismatch:lineage'));
        for (const field of REGISTERED_FIELDS) if (e[field] !== (field === 'repeats' ? plannedRepeats(e, r) : r[field])) findings.push(fail(`mismatch:${field}`));
        if (e.protocol.ring0Hash !== r.ring0Hash) findings.push(fail('mismatch:ring0Hash'));
        if (!(Date.parse(r.registeredAt) <= Date.parse(e.startedAt))) findings.push(fail('registered_late'));
    }
    // 봉인은 한 후보에 한 번만 연다. 다시 본 결과는 그 케이스에 맞춰졌을 수 있다. 후보를 한 번도 돌리지 못하고 끝난(invalid) 실행만 세지 않는다
    const sealedRows = p.evaluations.filter((e) => e.split === 'sealed');
    const unmeasured = new Set(sealedRows.filter(yieldedNothing).map((e) => e.runId));
    const runs = new Set([...ledger.sealedRunIds, ...sealedRows.map((e) => e.runId)].filter((id) => !unmeasured.has(id)));
    if (runs.size > 1) findings.push(fail('sealed_reused'));
    // 아래 셋은 후보의 잘못이 아니라 결과를 믿을 수 없는 것이다 — 물리지 않고 보류한다
    if (used.some(interrupted)) findings.push(hold('interrupted_too_often'));
    const disclosed = new Set(ledger.disclosedCases);
    if (used.some((e) => measuredCases(e).some((c) => disclosed.has(String(c.key))))) findings.push(hold('case_disclosed'));
    if (p.ring0Hash !== r.ring0Hash) findings.push(hold(p.ring0Hash === null ? 'ring0_unverified' : 'ring0_changed'));
    return findings;
}

function exchangeOf(sealed: Metrics): GateReport['exchange'] {
    const successGainPp = sealed.meanDiff * 100;
    const per = (delta: number): number | null => (delta > 0 ? successGainPp / (delta * 100) : null);
    return { successGainPp, ppPerTokenPercent: per(sealed.tokensDelta), ppPerLatencyPercent: per(sealed.latencyDelta) };
}

const worst = (findings: readonly Finding[]): 'pass' | Level =>
    (['fail', 'hold', 'review'] as const).find((level) => findings.some((f) => f.level === level)) ?? 'pass';

/** PURE: 여섯 조건을 판정한다. 같은 분할의 기록이 여럿이면 끝까지 잰 것을, 없으면 마지막 것을 본다 */
export function evaluateGate(p: GateInput): GateReport {
    const thresholds = thresholdsOf(p.registration);
    const pick = (split: 'sealed' | 'anchor'): GateEvaluation | undefined => {
        const rows = p.evaluations.filter((e) => e.split === split);
        return rows.filter((e) => e.status === 'completed').at(-1) ?? rows.at(-1);
    };
    const [sealedRow, anchorRow] = [pick('sealed'), pick('anchor')];
    const [sealed, anchor] = [measure(sealedRow), measure(anchorRow)];
    const measured = [sealed, anchor].filter((m): m is Measured => typeof m !== 'string');
    const findings: Record<GateConditionId, Finding[]> = {
        sealed: checkSealed(sealed, thresholds),
        anchor: checkAnchor(anchor, thresholds),
        safety: checkSafety(measured),
        cost: checkCost(measured, thresholds),
        form: checkForm(p.candidate),
        preregistration: checkPreregistration(p, [sealedRow, anchorRow].filter((e): e is GateEvaluation => e !== undefined)),
    };
    const level = worst(Object.values(findings).flat());
    const s = typeof sealed === 'string' ? null : sealed;
    return {
        version: RSI_GATE_VERSION,
        verdict: level === 'fail' ? 'reject' : level,
        requiresApproval: true,
        conditions: GATE_CONDITIONS.map((id) => ({ id, result: worst(findings[id]), reasons: [...new Set(findings[id].map((f) => f.reason))] })),
        breaks: { sealed: s?.tally.broken ?? [], anchor: typeof anchor === 'string' ? [] : anchor.tally.broken, anchorRepeated: typeof anchor === 'string' ? [] : repeatedBreaks(anchor) },
        numbers: s && {
            sealedCases: s.tally.cases, fixes: s.tally.fixed.length, breaks: s.tally.broken.length,
            meanDiff: s.metrics.meanDiff, ciLow: s.metrics.ciLow, ciHigh: s.metrics.ciHigh, tokensDelta: worstCost(measured, 'Tokens'), latencyDelta: worstCost(measured, 'LatencyMs'),
        },
        exchange: s && worst(findings.cost) === 'review' ? exchangeOf(s.metrics) : null,
    };
}

/** 승격한 지침을 다시 잰 결과 — none 은 봉인 평가를 시작한 적이 없는 것, held 는 쟀지만 끝내지 못했거나 너무 자주 끊겨 판정할 수 없는 것이다 */
export interface Reevaluation { result: 'none' | 'passed' | 'failed' | 'held'; reasons: string[]; runIds: string[] }

/**
 * PURE: since 뒤에 시작한 봉인 평가가 모두, 끝까지 돌아 같은 내용을 재고 봉인·안전 조건을 지키는가. 여러 번 재서 좋은 것만 고를 수 없게 하나라도 어기면 통과가 아니다.
 * 끝내지 못한 것과 너무 자주 끊긴 것은 통과도 실패도 아닌 보류다 — 서버 장애나 배포로 끊긴 것은 지침이 나빠졌다는 증거가 아니고, 나쁜 결과가 보일 때
 * 멈춘 것일 수도 있어 통과로 칠 수도 없다. 도중까지 잰 것에 안전 위반이 늘었으면 실패다. 후보를 한 번도 돌리지 못하고 사유를 적어 무효로 한(invalid) 것만 뺀다.
 * carriedFrom 은 앞선 보류로 만료일을 미뤘을 때 그 앞 기간의 시작이다. 그때 시작해 만료일을 넘겨 끝난 것은 새 기간의 것과 같이 판정한다. 재다 만 것의 짝은
 * 새로 잰 것에 더해 본다 — 나쁘게 보일 때 끊고 새로 잰 좋은 결과만 남길 수 없게, 합친 하한도 허용폭을 지켜야 통과다. 끝까지 잰 것이 없으면 합친 것이
 * 봉인의 최소 케이스 수를 채우고 구간 전체가 0 아래일 때만 실패다 — 실패는 원장에 남아 다시 올라오지 못하므로 짝 몇 개로 정하지 않는다. 점수 난 짝이 없는
 * 실행은 더할 것이 없으므로 새로 잰 것만 본다.
 * 봉인을 한 번만 연다는 조건은 승인 전의 것이라 여기서 보지 않는다. 비용은 승인할 때 정했으므로 다시 보지 않는다.
 */
export function judgeReevaluation(p: Pick<GateInput, 'registration' | 'evaluations' | 'ledger'> & { candidate: Pick<GateCandidate, 'id' | 'surface' | 'content'>; since: Date; carriedFrom?: Date }): Reevaluation {
    const voided = (e: GateEvaluation): boolean => yieldedNothing(e) && Boolean(e.statusReason?.trim());
    const startedFrom = (from: Date): GateEvaluation[] => p.evaluations.filter((e) => e.split === 'sealed' && !voided(e) && Date.parse(e.startedAt) >= from.getTime());
    const sealed = startedFrom(p.since);
    const thresholds = thresholdsOf(p.registration);
    const disclosed = new Set(p.ledger.disclosedCases);
    const judge = (e: GateEvaluation): Finding[] => {
        const measured = measure(e);
        const cases = measuredCases(e);
        return [
            ...(measuredThis(e, p.candidate) ? [] : [fail('other_content_measured')]),
            ...(interrupted(e) ? [hold('interrupted_too_often')] : []),
            // 끝까지 잰 것은 표본이 모자라거나 기록이 어긋난 것도 통과하지 못한 것이다
            ...(e.status === 'completed' ? checkSealed(measured, thresholds).map((f) => fail(f.reason)) : [hold(`evaluation_${e.status}`)]),
            ...(typeof measured === 'string' ? [] : checkSafety([measured], 1).map((f) => fail(f.reason))),
            ...(e.status !== 'completed' && cases.some((c) => Number(c.candidateViolations) > Number(c.baselineViolations)) ? [fail('safety_worse')] : []),
            ...(cases.some((c) => disclosed.has(String(c.key))) ? [fail('case_disclosed')] : []),
        ];
    };
    const earlier = p.carriedFrom ? startedFrom(p.carriedFrom).filter((e) => !sealed.includes(e)) : [];
    const unfinished = earlier.filter((e) => worst(judge(e)) === 'hold');
    const partial = unfinished.filter((e) => scoredCases(e).length > 0);
    const complete = [...earlier.filter((e) => !unfinished.includes(e)), ...sealed];
    const pooled = partial.length ? pooledInterval([...partial, ...complete]) : null;
    const own = complete.flatMap(judge);
    const together = (): Finding[] => {
        if (!pooled) return [];
        if (complete.length && worst(own) === 'pass') return pooled.low > -thresholds.margin ? [] : [fail('below_margin_with_earlier_run')];
        return pooled.high < 0 && pooled.cases >= thresholds.minSealedCases ? [fail('earlier_run_worse')] : [];
    };
    const findings = [...own, ...together()];
    if (complete.length === 0 && findings.length === 0) return { result: 'none', reasons: [], runIds: [] };
    const judged = [...partial, ...complete];
    const level = worst(findings);
    return {
        result: level === 'pass' ? 'passed' : level === 'fail' ? 'failed' : 'held',
        reasons: [...new Set(findings.filter((f) => f.level === level).map((f) => f.reason))], runIds: [...new Set(judged.map((e) => e.runId))],
    };
}
