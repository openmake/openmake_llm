/**
 * 승격된 후보의 만료 전 재평가(docs/rsi/protocol.md 5절) — 봉인을 한 번 더 열어 지금도 나은지 본다.
 *
 * 처음 평가(runHoldout)는 같은 글에 봉인을 다시 열지 않는다. 승격된 지침은 만료일이 가까워지면 다시 재야 유지되므로 그때만 따로 연다.
 *  · 만료일 앞의 정해진 기간 안에서, 만료일 하나에 한 번이다. 끝까지 재지 못했을 때만 사유를 적고 다시 돌리며, 앞의 것은 그 사유와 함께 무효로 적는다.
 *  · 봉인만 잰다. 탐색은 후보를 고르는 단계라 필요 없고, 만료 정리는 봉인의 결과만 읽는다.
 *  · 원장에는 남기지만 계보의 봉인 횟수로는 세지 않는다. 그 상한은 고쳐 가며 통과할 때까지 여는 것을 막는 것이고, 재평가는 같은 글을 그대로 잰다.
 *  · 사전 등록은 다시 하지 않는다(후보마다 한 번이다). 계획은 봉인을 열기 전에 평가 기록에 해시와 함께 남는다.
 *
 * 유지할지 강등할지는 여기서 정하지 않는다. 기록을 읽는 만료 정리가 정한다.
 *
 * @module evaluation/rsi/reevaluation
 */
import { RSI_REEVALUATION_DAYS } from '../../config/rsi-gate';
import type { PromotionWindow, RsiEvaluationRow } from '../../data/repositories/rsi-evaluation-repository';
import { candidateFilter, type RsiCandidate } from './candidate';
import { TokenBudget } from './paired-runner';
import { storedCandidateMismatch } from './preregistration';
import { HOLDOUT_EVALUATOR, openHoldoutCases } from './sealed-cases';
import { RSI_RERUN_REASON_MIN_CHARS } from './settings';
import { assertPlan, estimateHoldoutTokens, planHash, runStage, type EvaluationDeps, type EvaluationPlan, type EvaluationReport, type EvaluationStore, type StageDeps } from './staged-evaluation';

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
    const window = await deps.promotionWindow(candidate.id);
    const refusal = reevaluationRefusal(window, (deps.now ?? (() => new Date()))());
    if (refusal) throw new Error(`${refusal} — 봉인을 열지 않는다`);
    const mismatch = storedCandidateMismatch(candidate, window);
    if (mismatch) throw new Error(`${mismatch} — 봉인을 열지 않는다`);
    if (window?.expiresAt !== period.expiresAt) throw new Error(`계획을 세운 뒤 만료일이 바뀌었다(${period.expiresAt} → ${window?.expiresAt}) — 계획을 다시 세워야 한다`);

    const openings = (await deps.ledger.listOpenings({ contentKey: plan.contentKey, rubricId: plan.rubricId, parentVersion: plan.parentVersion }))
        .filter((o) => o.sameContent && o.split === 'sealed' && o.reevaluation === period.expiresAt);
    if (openings.some((o) => o.status === 'completed')) throw new Error(`이 만료일(${period.expiresAt})의 재평가는 이미 했다 — 좋은 결과가 나올 때까지 다시 열지 않는다`);
    // 도중에 죽었거나 예산에 걸린 것도 결과를 내지 않았다. 막아 두면 멀쩡한 지침이 만료로 내려간다
    const rerun = openings.length > 0;
    const reason = opts.rerunReason?.trim() ?? '';
    if (rerun && reason.length < RSI_RERUN_REASON_MIN_CHARS) {
        throw new Error(`끝내지 못한 재평가가 있다 — 다시 열려면 사람이 사유를 ${RSI_RERUN_REASON_MIN_CHARS}자 이상 적어야 한다(원장에 남는다)`);
    }

    const rows = await deps.store.listByCandidate(plan.candidateHash);
    const before = rows.filter((r) => r.split === 'sealed' && r.status === 'completed').at(-1);
    if (!before) throw new Error('이 후보를 처음 평가한 봉인 기록이 없다 — 재평가가 아니다');
    // 처음 평가에 쓴 예산은 세지 않는다 — 이 만료일의 재평가에 쓴 것만 이어서 센다
    const samePeriod = (r: RsiEvaluationRow): boolean => (r.protocol as Partial<EvaluationPlan>).reevaluation?.expiresAt === period.expiresAt;
    const budget = new TokenBudget(plan.budgetTokens, rows.filter(samePeriod).reduce((n, r) => n + r.spentTokens, 0));
    const needed = estimateHoldoutTokens(before.caseResults, plan, candidate, ['sealed']);
    if (needed > budget.remaining) throw new Error(`남은 예산 ${budget.remaining} 토큰으로는 봉인(약 ${needed})을 끝낼 수 없다 — 봉인을 열지 않는다`);

    // 만료 정리는 끝내지 않은 실행도 통과하지 못한 것으로 센다 — 무효로 적지 않으면 다시 재서 통과해도 내려간다
    const unfinished = rows.filter((r) => samePeriod(r) && (r.status === 'running' || r.status === 'budget_exceeded')).map((r) => r.runId);
    if (unfinished.length > 0) await deps.store.voidUnfinished(unfinished, `다시 잼: ${reason || '케이스를 열기 전에 끝남'}`);

    const filter = candidateFilter(candidate, plan.excludeStrata);
    const sealed = await runStage('sealed', candidate, plan, budget, deps, async () => deps.virtualCases?.('sealed', filter) ?? openHoldoutCases(
        'sealed',
        {
            exposedTo: HOLDOUT_EVALUATOR, exposure: 'evaluation', candidateId: candidate.id, runId: deps.runId,
            purpose: `sealed 재평가(만료 ${period.expiresAt})${rerun ? ` — 재실행 사유: ${reason}` : ''}`,
        },
        deps.ledger,
        filter,
    ));
    return { protocolHash: planHash(plan), guidance: plan.guidance, stages: [sealed], stoppedBecause: sealed.status === 'completed' ? null : '평가가 끝까지 돌지 못했다' };
}
