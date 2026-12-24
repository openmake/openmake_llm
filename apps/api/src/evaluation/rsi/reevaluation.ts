/**
 * 승격된 후보의 만료 전 재평가(docs/rsi/protocol.md 5절) — 봉인을 한 번 더 열어 지금도 나은지 본다.
 *
 * 처음 평가(runHoldout)는 같은 글에 봉인을 다시 열지 않는다. 승격된 지침은 만료일이 가까워지면 다시 재야 유지되므로 그때만 따로 연다.
 *  · 만료일 앞의 정해진 기간 안에서, 만료일 하나에 한 번이다. 끊긴 것은 같은 조건이면 이어 돌린다. 케이스를 하나라도 잰 채 이을 수 없게 됐으면 다시 재지 않는다 —
 *    나쁜 결과가 보일 때 끊고 새로 재는 길이 된다. 하나도 재지 못했거나 재지 못하고 끝났을 때만 사유를 적고 다시 돌린다.
 *  · 봉인만 잰다. 탐색은 후보를 고르는 단계라 필요 없고, 만료 정리는 봉인의 결과만 읽는다.
 *  · 원장에는 남기지만 계보의 봉인 횟수로는 세지 않는다. 그 상한은 고쳐 가며 통과할 때까지 여는 것을 막는 것이고, 재평가는 같은 글을 그대로 잰다.
 *  · 사전 등록은 다시 하지 않는다(후보마다 한 번이다). 계획은 봉인을 열기 전에 평가 기록에 해시와 함께 남는다.
 *
 * 유지할지 강등할지는 여기서 정하지 않는다. 기록을 읽는 만료 정리가 정한다.
 *
 * @module evaluation/rsi/reevaluation
 */
import { RSI_REEVALUATION_DAYS } from '../../config/rsi-gate';
import type { PromotionWindow, RsiEvaluationRow, RsiRunLock } from '../../data/repositories/rsi-evaluation-repository';
import { candidateFilter, type RsiCandidate } from './candidate';
import { resumeNotice, resumeRefusal, runOwner, withRunLock } from './evaluation-resume';
import { EvaluationPausedError, TokenBudget } from './paired-runner';
import { storedCandidateMismatch } from './preregistration';
import { sealedConditionsRefusal } from './run-conditions';
import { HOLDOUT_EVALUATOR, openHoldoutCases } from './sealed-cases';
import { RSI_MAX_REEVALUATION_RERUNS, RSI_RERUN_REASON_MIN_CHARS } from './settings';
import { assertPlan, estimateHoldoutTokens, hasMeasured, planHash, runStage, type EvaluationDeps, type EvaluationPlan, type EvaluationReport, type EvaluationStore, type StageDeps } from './staged-evaluation';

const DAY_MS = 86_400_000;

export interface ReevaluationDeps extends StageDeps {
    store: EvaluationStore & {
        /** 끝까지 재지 못한 평가를 사유와 함께 무효로 적는다 */
        voidUnfinished: (runIds: readonly string[], reason: string) => Promise<void>;
    };
    ledger: EvaluationDeps['ledger'];
    /** 승격돼 적용 중인 후보와 만료일 — 적용 중이 아니면 null */
    promotionWindow: (candidateId: string) => Promise<PromotionWindow | null>;
    now?: () => Date;
}

/** PURE: 지금 재평가할 수 있나 — 할 수 없으면 이유 */
export function reevaluationRefusal(window: PromotionWindow | null, now: Date): string | null {
    if (!window) return '승격돼 적용 중인 후보가 아니다 — 재평가할 것이 없다';
    const expires = Date.parse(window.expiresAt);
    if (now.getTime() >= expires) return `이미 만료됐다(${window.expiresAt}) — 새 후보로 처음부터 평가한다`;
    const opens = expires - RSI_REEVALUATION_DAYS * DAY_MS;
    return now.getTime() < opens ? `재평가는 만료 ${RSI_REEVALUATION_DAYS}일 전(${new Date(opens).toISOString()})부터 할 수 있다` : null;
}

export async function runReevaluation(candidate: RsiCandidate, plan: EvaluationPlan, deps: ReevaluationDeps, opts: { rerunReason?: string } = {}): Promise<EvaluationReport> {
    assertPlan(candidate, plan);
    const { reevaluation: period } = plan;
    if (!period) throw new Error('재평가로 등록한 계획이 아니다');
    // 만료 정리는 재평가로 연 봉인이 모두 통과하기를 요구한다 — 다른 모델의 결과가 섞이면 안 된다
    if (plan.group || deps.runModelId !== undefined) throw new Error('재평가는 계획의 봉인 모델 하나로만 한다');
    return withRunLock(deps, runOwner(plan), (lock) => reevaluateUnderLock(candidate, plan, period, deps, opts, lock));
}

/** 봉인을 다시 열기 전에 정해지는 것 — 실행기와 사전 점검(preflight)이 같은 것을 본다 */
export interface ReevaluationState {
    /** 열 수 없는 이유 — 적용 중인 후보·만료일·앞선 결과 쪽 */
    refusal: string | null;
    resume?: RsiEvaluationRow;
    /** 이 만료일에 하나도 재지 못하고 끊겼고 이을 수도 없는 실행 — 다시 잴 때 무효로 적는다 */
    abandoned: string[];
    /** 끝내지 못한 것을 다시 여는가 — 그렇다면 사람이 적어야 하는 것 */
    reasonNeeded: string | null;
    budget: TokenBudget;
    needed: number | null;
    budgetRefusal: string | null;
}

/** 지금 재평가할 수 있는지 본다. 아무것도 열거나 적지 않는다 */
export async function inspectReevaluation(
    candidate: RsiCandidate, plan: EvaluationPlan, period: { expiresAt: string }, deps: Pick<ReevaluationDeps, 'store' | 'ledger' | 'conditions' | 'promotionWindow' | 'now'>,
): Promise<ReevaluationState> {
    const window = await deps.promotionWindow(candidate.id);
    const openings = (await deps.ledger.listOpenings({ contentKey: plan.contentKey, rubricId: plan.rubricId, parentVersion: plan.parentVersion }))
        .filter((o) => o.sameContent && o.split === 'sealed' && o.reevaluation === period.expiresAt);
    const rows = await deps.store.listByCandidate(plan.candidateHash);
    // 끊긴 것은 같은 조건이면 이어 돌린다 — 새로 여는 것이 아니므로 사유를 묻지 않는다
    const last = rows.filter((r) => r.split === 'sealed' && r.protocolHash === planHash(plan)).at(-1);
    const cannotResume = last?.status === 'running' ? resumeRefusal(last, plan, plan.holdout.model, deps.conditions) : null;
    const resume = last?.status === 'running' && !cannotResume ? last : undefined;
    const before = rows.filter((r) => r.split === 'sealed' && r.status === 'completed').at(-1);
    const inPeriod = rows.filter((r) => (r.protocol as Partial<EvaluationPlan>).reevaluation?.expiresAt === period.expiresAt);
    // 처음 평가에 쓴 예산은 세지 않는다 — 이 만료일의 재평가에 쓴 것만 이어서 센다. 상한은 처음 등록한 것이다 — 계획을 새로 세워 올리지 못한다
    const budget = new TokenBudget(Math.min(plan.budgetTokens, ...inPeriod.map((r) => r.budgetTokens)), inPeriod.reduce((n, r) => n + r.spentTokens, 0));
    // 도중의 결과를 볼 수 있었던 것 — 조건을 바꿔 다시 재면 좋은 쪽을 고르는 것이 된다
    const seen = inPeriod.filter((r) => r !== resume && hasMeasured(r));
    const halfway = seen.find((r) => r.status !== 'completed' && (r.status !== 'invalid' || r.run?.abandoned));
    const unmeasured = seen.filter((r) => r.status === 'invalid').length;
    const needed = before ? estimateHoldoutTokens(before.caseResults, plan, candidate, ['sealed']) : null;

    const closed = reevaluationRefusal(window, (deps.now ?? (() => new Date()))()) ?? storedCandidateMismatch(candidate, window);
    const refusal = closed ? `${closed} — 봉인을 열지 않는다`
        : window?.expiresAt !== period.expiresAt ? `계획을 세운 뒤 만료일이 바뀌었다(${period.expiresAt} → ${window?.expiresAt}) — 계획을 다시 세워야 한다`
            : openings.some((o) => o.status === 'completed') ? `이 만료일(${period.expiresAt})의 재평가는 이미 했다 — 좋은 결과가 나올 때까지 다시 열지 않는다`
                : halfway ? `이 만료일(${period.expiresAt})의 재평가(실행 ${halfway.runId})를 도중까지 쟀다${cannotResume ? `(이을 수 없다: ${cannotResume})` : ''} — 다시 재지 않는다${halfway.status === 'running' ? '. 시작할 때의 조건으로 이어야 한다' : ''}`
                    : unmeasured > RSI_MAX_REEVALUATION_RERUNS ? `이 만료일(${period.expiresAt})의 재평가를 재지 못한 채 ${unmeasured}번 끝냈다 — 더 열지 않는다`
                        : before ? null : '이 후보를 처음 평가한 봉인 기록이 없다 — 재평가가 아니다';
    return {
        refusal, resume, budget, needed,
        abandoned: inPeriod.filter((r) => r !== resume && !hasMeasured(r) && (r.status === 'running' || r.status === 'budget_exceeded')).map((r) => r.runId),
        // 하나도 재지 못한 것과 재지 못하고 끝난 것은 결과를 내지 않았다. 막아 두면 멀쩡한 지침이 만료로 내려간다
        reasonNeeded: !resume && openings.length > 0
            ? `끝내지 못한 재평가가 있다${cannotResume ? `(이을 수 없다: ${cannotResume})` : ''} — 다시 열려면 사람이 사유를 ${RSI_RERUN_REASON_MIN_CHARS}자 이상 적어야 한다(원장에 남는다)` : null,
        budgetRefusal: !resume && needed !== null && needed > budget.remaining
            ? `남은 예산 ${budget.remaining} 토큰으로는 봉인(약 ${needed})을 끝낼 수 없다 — 봉인을 열지 않는다` : null,
    };
}

async function reevaluateUnderLock(
    candidate: RsiCandidate, plan: EvaluationPlan, period: { expiresAt: string }, deps: ReevaluationDeps, opts: { rerunReason?: string }, lock: RsiRunLock,
): Promise<EvaluationReport> {
    const { refusal, resume, abandoned, reasonNeeded, budget, budgetRefusal } = await inspectReevaluation(candidate, plan, period, deps);
    if (refusal) throw new Error(refusal);
    const reason = opts.rerunReason?.trim() ?? '';
    if (reasonNeeded && reason.length < RSI_RERUN_REASON_MIN_CHARS) throw new Error(reasonNeeded);
    if (budgetRefusal) throw new Error(budgetRefusal);
    const dirty = sealedConditionsRefusal(deps.conditions);
    if (dirty) throw new Error(dirty);
    if (deps.shouldStop?.()) throw new EvaluationPausedError('봉인을 열기 전에 멈추라는 신호를 받았다 — 아무것도 열지 않았다');

    // 만료 정리는 끝내지 않은 실행도 통과하지 못한 것으로 센다 — 무효로 적지 않으면 다시 재서 통과해도 내려간다
    if (abandoned.length > 0) await deps.store.voidUnfinished(abandoned, `다시 잼: ${reason || '케이스를 열기 전에 끝남'}`);
    if (resume) deps.notify?.(resumeNotice(resume));
    const filter = candidateFilter(candidate, plan.excludeStrata);
    const sealed = await runStage('sealed', candidate, plan, budget, deps, async (runId) => deps.virtualCases?.('sealed', filter) ?? openHoldoutCases(
        'sealed',
        {
            exposedTo: HOLDOUT_EVALUATOR, exposure: 'evaluation', candidateId: candidate.id, runId,
            purpose: `sealed 재평가(만료 ${period.expiresAt})${resume ? ' — 끊긴 실행을 이어 돌림' : reasonNeeded ? ` — 재실행 사유: ${reason}` : ''}`,
        },
        deps.ledger,
        filter,
    ), { lock, resume });
    return { protocolHash: planHash(plan), guidance: plan.guidance, stages: [sealed], stoppedBecause: sealed.status === 'completed' ? null : '평가가 끝까지 돌지 못했다' };
}
