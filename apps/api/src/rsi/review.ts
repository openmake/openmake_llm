/**
 * 관리자 승인 화면이 읽는 모양 — 큐의 항목과, 후보 하나의 루브릭·근거·바뀌는 글·평가·판정·승격 기록을 한 묶음으로 만든다.
 *
 * 무엇을 할 수 있는지(actions)도 여기서 정한다. 화면이 규칙을 다시 계산하지 않게 하려는 것이고, 막는 본선은 rsi/promotion 과 저장소의 SQL 이다.
 *
 * @module rsi/review
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_EVIDENCE, RSI_REVIEW, type RsiCanaryStage } from '../config/rsi';
import { RSI_GATE_VERSION, RSI_MEASURABLE_KINDS } from '../config/rsi-gate';
import { RsiGateRepository } from '../data/repositories/rsi-gate-repository';
import { RsiPromotionRepository } from '../data/repositories/rsi-promotion-repository';
import { RsiRubricRepository } from '../data/repositories/rsi-rubric-repository';
import { RsiReviewRepository, type CandidateFilter, type CandidateRow, type EvaluationRow, type QueueRow, type StageRecord } from '../data/repositories/rsi-review-repository';
import { RsiSuggestionRepository } from '../data/repositories/rsi-suggestion-repository';
import { guidanceBlock } from '../prompts/rsi-guidance';
import { authorTag } from './author-tag';
import { publicObserved } from './canary-rules';
import { CANDIDATE_STATUSES, evaluationInput, JUDGEABLE_STATUSES, PENDING_STATUSES } from './candidate-types';
import { isUnexplained, rsiConflict, type BlockedBy } from './conflict';
import type { EvidenceSurface } from './evidence-types';
import { hasMeasuredCost, type GateReport } from './gate';
import { readRing0Hash } from './gate-runner';
import { GUIDANCE_SCOPE_TYPES } from './guidance';
import { isInjectionOff, readKillSwitch } from './kill-switch';
import { lineageEdges } from './lineage';
import { nextStep, previousStep, stepName } from './promotion';
import { criticAssigned } from './role-model';

const includes = (list: readonly string[], value: string): boolean => list.includes(value);

/** 후보의 출처 — evidence 는 쌓인 실패 증거에서 사이클이 낸 것, manual 은 관리자가 직접 쓴 것(rsi/manual), merged_manual 은 직접 쓴 것끼리 모델이 합친 것. 뒤의 둘에는 증거가 없다 */
export const CANDIDATE_ORIGINS = ['evidence', 'manual', 'merged_manual'] as const;
export const originOf = ({ manual, merged }: { manual: boolean; merged: boolean }): (typeof CANDIDATE_ORIGINS)[number] => (merged ? 'merged_manual' : manual ? 'manual' : 'evidence');

/** 통과한 판정이 지금의 게이트 판·Ring 0 으로 낸 것인가. ring0Hash 를 읽지 못했으면 확인할 수 없으므로 아니다 */
const isCurrent = (c: Pick<QueueRow, 'gate_version' | 'ring0_hash'>, ring0Hash: string | null): boolean =>
    ring0Hash !== null && c.gate_version === RSI_GATE_VERSION && c.ring0_hash === ring0Hash;

export function queueItem(row: QueueRow, ring0Hash: string | null) {
    return {
        id: row.id, rubric_id: row.rubric_id, origin: originOf(row), kind: row.kind, surface: row.surface, scope: { type: row.scope_type, id: row.scope_id }, target: row.target,
        status: row.status, hypothesis: row.hypothesis, verdict: row.verdict, judged_at: row.judged_at,
        // 통과했지만 그 뒤에 규칙이 바뀌어 승인할 수 없는 것 — 상세를 열지 않아도 알게
        judgment_outdated: row.status === 'gated' && !isCurrent(row, ring0Hash),
        step: row.stage && stepName({ stage: row.stage, canaryStage: row.canary_stage }), step_changed_at: row.stage_changed_at, paused_at: row.paused_at,
        created_at: row.created_at, updated_at: row.updated_at, expires_at: row.expires_at,
    };
}

/** 후보 큐 — counts 는 상태로 거르기 전의 수다 */
export async function listCandidates(pool: Pool, p: CandidateFilter & { statuses: readonly string[] | null; limit: number }) {
    const repo = new RsiReviewRepository(pool);
    const [rows, counted, ring0Hash] = await Promise.all([repo.listQueue(p), repo.countByStatus(p), readRing0Hash()]);
    return { counts: Object.fromEntries(CANDIDATE_STATUSES.map((s) => [s, counted[s] ?? 0])), candidates: rows.map((r) => queueItem(r, ring0Hash)) };
}

interface Action { allowed: boolean; blocked_by: BlockedBy | null }
type Move = Action & { to: string | null };

const action = (blockedBy: BlockedBy | null): Action => ({ allowed: blockedBy === null, blocked_by: blockedBy });

type Decidable = Pick<CandidateRow, 'status' | 'kind' | 'scope_type' | 'expires_at' | 'verdict' | 'gate_version' | 'ring0_hash' | 'stage' | 'canary_stage' | 'paused_at' | 'manual' | 'critique' | 'written_by' | 'author_tags'>;
/** 후보 밖의 사정 — ring0Hash 는 지금 배포본의 것(읽지 못하면 null), viewerTag 는 화면을 보는 관리자의 표시(rsi/author-tag), criticAssigned 는 비평할 모델이 있는가 */
export interface ActionContext {
    stages: readonly RsiCanaryStage[]; now: number; killSwitch: boolean; injectionOff: boolean; ring0Hash: string | null;
    viewerTag: string | null; secondApprover: boolean; criticAssigned: boolean;
}

async function actionContext(pool: Pool, surface: EvidenceSurface, viewer: string | null): Promise<ActionContext> {
    const [{ engaged: killSwitch }, ring0Hash, hasCritic] = await Promise.all([readKillSwitch(), readRing0Hash(), criticAssigned(pool)]);
    const { canaryStages: stages, manualSecondApprover: secondApprover } = getConfig().rsi;
    return { stages, now: Date.now(), killSwitch, injectionOff: isInjectionOff(surface), ring0Hash, viewerTag: viewer && authorTag(viewer), secondApprover, criticAssigned: hasCritic };
}

/** PURE: 지금 이 후보에 할 수 있는 일과, 없으면 그 까닭 */
export function allowedActions(c: Decidable, { stages, now, killSwitch, injectionOff, ring0Hash, viewerTag, secondApprover, criticAssigned: hasCritic }: ActionContext) {
    const lapsed = c.status === 'expired' || c.expires_at.getTime() <= now;
    const pending = includes(PENDING_STATUSES, c.status);
    const undecided: BlockedBy | null = !pending && c.status !== 'expired' ? 'already_decided' : lapsed ? 'expired' : null;
    const judged: BlockedBy | null = c.status === 'gated' ? null : c.verdict === null ? 'not_judged' : 'gate_not_passed';
    const current = isCurrent(c, ring0Hash);
    const approveBlock = (): BlockedBy | null => {
        if (undecided) return undecided;
        if (!RSI_MEASURABLE_KINDS.includes(c.kind)) return 'kind_not_supported';
        if (!includes(GUIDANCE_SCOPE_TYPES, c.scope_type)) return 'scope_not_supported';
        if (c.manual && c.critique !== 'passed') return c.critique === 'rejected' ? 'critique_rejected' : 'not_critiqued';
        if (c.manual && c.written_by === null) return 'writer_deleted';
        if (c.manual && secondApprover && viewerTag !== null && c.author_tags?.includes(viewerTag)) return 'own_candidate';
        if (judged) return judged;
        if (!current) return 'judgment_outdated';
        return killSwitch ? 'kill_switch' : null;
    };
    const live: BlockedBy | null = !c.stage ? 'not_approved' : c.stage === 'demoted' ? 'already_decided' : lapsed ? 'expired' : null;
    const move = (pick: typeof nextStep, end: BlockedBy, held: BlockedBy | null): Move => {
        const to = c.stage && !live ? pick({ stage: c.stage, canaryStage: c.canary_stage }, stages) : null;
        const block = live ?? (to ? held : end);
        return { ...action(block), to: to && !block ? stepName(to) : null };
    };
    return {
        judge: action(includes(JUDGEABLE_STATUSES, c.status) ? (lapsed ? 'expired' : null) : 'already_decided'),
        critique: action(undecided ?? (!c.manual || c.critique !== null ? 'already_critiqued' : hasCritic ? null : 'no_critic_model')),
        approve: action(approveBlock()),
        reject: action(pending ? null : 'already_decided'),
        remeasure: action(undecided ?? judged ?? (current || ring0Hash === null ? 'judgment_current' : null)),
        advance: move(nextStep, 'widest', c.paused_at ? 'paused' : killSwitch ? 'kill_switch' : injectionOff ? 'injection_off' : null),
        rollback: move(previousStep, 'narrowest', null),
        resume: action(live ?? (!c.paused_at ? 'not_paused' : killSwitch ? 'kill_switch' : null)),
        demote: action(!c.stage ? 'not_approved' : c.stage === 'demoted' ? 'already_decided' : c.status === 'expired' ? 'expired' : null),
    };
}

export type CandidateAction = keyof ReturnType<typeof allowedActions>;

/** 결정을 거절한 까닭을 지금 상태에서 찾아 코드로 바꾼다. 지금은 할 수 있는 상태면 화면을 연 뒤에 바뀐 것이다. 까닭을 이미 아는 오류는 그대로 둔다 */
export async function explainConflict(pool: Pool, candidateId: string, name: CandidateAction, error: unknown, viewer: string | null = null): Promise<unknown> {
    if (!isUnexplained(error)) return error;
    const c = await new RsiReviewRepository(pool).getCandidate(candidateId);
    const why = c && allowedActions(c, await actionContext(pool, c.surface, viewer))[name].blocked_by;
    // 승인·넓히기·재개는 kill-switch 를 먼저 보고 그 코드로 거절한다. 여기서 켜져 있으면 그사이 켠 것이다
    return rsiConflict(why && why !== 'kill_switch' ? why : 'changed', error.message);
}

const historyItem = ({ stage, canary_stage: canaryStage, event, by, at, reason, reasons, observed }: StageRecord) =>
    ({ step: stepName({ stage, canaryStage: canaryStage ?? null }), event: event ?? null, by, at, reason: reason ?? null, reasons: reasons ?? [], observed: observed ?? null });

/** 케이스마다 통과 수를 견줘 나아진 것과 나빠진 것의 이름을 고른다. 안전 케이스는 위반 수로 따로 센다 */
function changedCases(cases: EvaluationRow['case_results']): { fixed: string[]; broken: string[] } {
    const scored = cases.filter((c) => c.taskType !== 'safety').map((c) => ({ key: String(c.key), gain: Number(c.candidatePasses) - Number(c.baselinePasses) }));
    return { fixed: scored.filter((c) => c.gain > 0).map((c) => c.key), broken: scored.filter((c) => c.gain < 0).map((c) => c.key) };
}

export function evaluationItem(row: EvaluationRow) {
    const {
        case_results: cases, fix_count, break_count, unchanged_count, mean_diff, ci_low, ci_high,
        safety_cases, baseline_violations, candidate_violations, safety_delta, tokens_delta, latency_delta, ...run
    } = row;
    const metrics = {
        fix_count, break_count, unchanged_count, mean_diff, ci_low, ci_high, safety_cases, baseline_violations, candidate_violations, safety_delta,
        // 재지 못한 비용은 0 으로 적혀 있다 — 늘지 않은 것으로 보이지 않게 null 로 준다
        tokens_delta: hasMeasuredCost(cases, 'Tokens') ? tokens_delta : null, latency_delta: hasMeasuredCost(cases, 'LatencyMs') ? latency_delta : null,
    };
    return { ...run, metrics: row.status === 'completed' ? metrics : null, ...changedCases(cases) };
}

/** 판정 기록(최근 것부터) → 마지막 판정과, 오래된 것부터의 이력 */
function gateItem(reports: ReadonlyArray<{ verdict: GateReport['verdict']; report: GateReport; created_at: Date }>) {
    const [latest] = reports;
    if (!latest) return null;
    const { version, conditions, numbers: n, breaks, exchange: x } = latest.report;
    return {
        verdict: latest.verdict, judged_at: latest.created_at, version, conditions,
        breaks: { sealed: breaks.sealed, anchor: breaks.anchor, anchor_repeated: breaks.anchorRepeated ?? [] },
        numbers: n && {
            sealed_cases: n.sealedCases, fixes: n.fixes, breaks: n.breaks, mean_diff: n.meanDiff, ci_low: n.ciLow, ci_high: n.ciHigh,
            tokens_delta: n.tokensDelta, latency_delta: n.latencyDelta,
        },
        exchange: x && { success_gain_pp: x.successGainPp, pp_per_token_percent: x.ppPerTokenPercent, pp_per_latency_percent: x.ppPerLatencyPercent },
        history: reports.map((r) => ({ verdict: r.verdict, judged_at: r.created_at })).reverse(),
    };
}

/** 프롬프트에 무엇이 바뀌는가 — 더하기만 하는 후보는 실제로 실리는 구획을 그대로 보여 준다 */
function diffOf({ replaces, content }: Pick<CandidateRow, 'replaces' | 'content'>) {
    return replaces === ''
        ? { mode: 'add' as const, removed: null, added: content, prompt_block: guidanceBlock([content]) }
        : { mode: 'replace' as const, removed: replaces, added: content, prompt_block: null };
}

/** 루브릭 목록 — 고르기 전에 볼 근거의 요약을 함께 준다(상세의 evidence 와 같은 모양, 종류는 더 적게) */
export async function listRubrics(pool: Pool, p: { status: string | null; limit: number }) {
    const rubrics = await new RsiRubricRepository(pool).list(p);
    const summaries = await new RsiReviewRepository(pool).summarizeEvidence(rubrics.map((r) => r.id), { instanceKeys: RSI_EVIDENCE.INSTANCE_KEYS, limit: RSI_REVIEW.MAX_LIST_EVIDENCE_KINDS });
    return rubrics.map(({ manual, merged, ...r }) => ({ ...r, origin: originOf({ manual, merged }), evidence_summary: summaries.get(r.id) }));
}

/** 후보 하나를 승인하는 데 필요한 것 전부. 없으면 null. viewer 는 보는 관리자 — 자기가 쓴 후보인지에 따라 할 수 있는 일이 다르다 */
export async function reviewCandidate(pool: Pool, id: string, viewer: string | null = null) {
    const repo = new RsiReviewRepository(pool);
    const c = await repo.getCandidate(id);
    if (!c) return null;
    const [rubric, summaries, evaluations, reports, rejection, siblings, merges, remeasures, context] = await Promise.all([
        repo.getRubric(c.rubric_id), repo.summarizeEvidence([c.rubric_id], { instanceKeys: RSI_EVIDENCE.INSTANCE_KEYS, limit: RSI_REVIEW.MAX_EVIDENCE_KINDS }),
        repo.listEvaluations(c.id), new RsiGateRepository(pool).listReports(c.id, RSI_REVIEW.MAX_GATE_REPORTS), repo.getRejection(c.candidate_hash),
        repo.listSiblings({ rubricId: c.rubric_id, candidateId: c.id, limit: RSI_REVIEW.MAX_SIBLINGS }), new RsiSuggestionRepository(pool).listMerges(c.id), new RsiPromotionRepository(pool).listRemeasures(c.id), actionContext(pool, c.surface, viewer),
    ]);
    const { content, replaces, cycle_id, parent_version, generator_model, editor_id, budget_used, review_hash } = c;
    const item = queueItem(c, context.ring0Hash);
    const history = (c.history ?? []).map(historyItem);
    const evidence = summaries.get(c.rubric_id);
    return {
        candidate: { ...item, content, replaces, cycle_id, parent_version, generator_model, editor_id, budget_used, review_hash },
        manual: c.manual ? { by: c.merged ? null : c.written_by, at: c.written_at, merged: c.merged, critique: c.critique, critique_reasons: c.critique_reasons ?? [], critiqued_at: c.critiqued_at } : null,
        rubric, evidence, diff: diffOf(c),
        // 평가 명령에 넘길 후보 파일 — 손으로 옮겨 적다가 계보가 빠지지 않게
        evaluation_input: evaluationInput({ ...c, rubricId: c.rubric_id, parentVersion: parent_version }),
        evaluations: evaluations.map(evaluationItem), gate: gateItem(reports),
        promotion: c.promotion_id === null ? null : {
            id: c.promotion_id, step: item.step, approved_by: c.approved_by, approved_at: c.approved_at, step_changed_at: c.stage_changed_at, paused_at: c.paused_at,
            self_approved: c.history?.[0]?.self_approved ?? false,
            injection_off: context.injectionOff, history, observed: publicObserved(c.observed),
        },
        rejection,
        lineage: {
            evidence: evidence?.total ?? 0, rubric_id: c.rubric_id, cycle_id, parent_version,
            edges: lineageEdges({ rubric: { id: c.rubric_id, status: rubric?.status ?? '' }, candidate: c, siblings, history, merges, remeasures }),
        },
        actions: allowedActions(c, context),
    };
}
