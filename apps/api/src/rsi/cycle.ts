/**
 * RSI 진단·제안 사이클 — 쌓인 실패 증거로 루브릭 초안을 만들고, 남은 예산으로 후보를 제안한 뒤, 적용 중인 지침의 정리를 제안하고,
 * 지침으로 풀리지 않는 것의 이슈 초안을 만든다. 평가와 승격은 여기서 하지 않는다.
 *
 * 한 번에 하나만 돈다(rsi_cycles 의 부분 고유 인덱스). 네 단계가 쓰는 토큰의 합은 RSI_CYCLE_BUDGET_TOKENS 를 넘지 않는다.
 * RSI_ENABLED 가 꺼져 있으면 사이클도 타이머도 없다. 제안과 비평이 같은 모델이면 돌리지 않는다(RSI_ALLOW_SAME_MODEL_CRITIC 로 푼다).
 *
 * @module rsi/cycle
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_CRITIC, RSI_CYCLE, RSI_PROPOSAL } from '../config/rsi';
import { RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import { RsiCycleRepository, type CycleResult, type CycleTrigger } from '../data/repositories/rsi-cycle-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { RsiRubricRepository } from '../data/repositories/rsi-rubric-repository';
import { singleFlight } from '../schedulers/single-flight';
import { createLogger } from '../utils/logger';
import { createCritic, criticCall } from './critic';
import { proposeIssues } from './issue';
import { proposeCandidates } from './proposer';
import { criticIsIndependent } from './role-model';
import { draftRubrics } from './rubric';
import { consolidateGuidance } from './sleep';

const logger = createLogger('RsiCycle');

export interface StartedCycle { id: string; /** 끝까지 돌면 풀린다 — 던지지 않는다 */ done: Promise<void> }

/** 제안기와 비평가가 같은 모델로 풀려 사이클이 멎는 배정인가 — 플래그와 따로 답해, 켜기 전에 알 수 있게 한다 */
export const sameModelBlocks = async (pool: Pool): Promise<boolean> => !getConfig().rsi.allowSameModelCritic && !(await criticIsIndependent(pool));

export type CycleBlock = 'disabled' | 'switched_off' | 'same_model_critic';
/** 사이클을 돌릴 수 없는 까닭 — 관리자 지표와 실행 API 가 보여 준다. 돌릴 수 있으면 null */
export async function cycleBlockedBy(pool: Pool): Promise<CycleBlock | null> {
    const { enabled, cycleEnabled } = getConfig().rsi;
    if (!enabled) return 'disabled';
    if (!cycleEnabled) return 'switched_off';
    return (await sameModelBlocks(pool)) ? 'same_model_critic' : null;
}

/**
 * 사이클 하나를 시작한다. 돌릴 수 없는 설정이거나(cycleBlockedBy), 이미 도는 것이 있거나, 자동 사이클의 간격이 지나지 않았으면 null.
 * budgetTokens 는 설정한 상한까지만 쓴다.
 */
export async function startRsiCycle(pool: Pool, p: { trigger: CycleTrigger; budgetTokens?: number; signal?: AbortSignal }): Promise<StartedCycle | null> {
    if (await cycleBlockedBy(pool)) return null;
    const config = getConfig().rsi;
    const budget = Math.min(p.budgetTokens ?? config.cycleBudgetTokens, config.cycleBudgetTokens);
    const cycles = new RsiCycleRepository(pool);
    const id = await cycles.begin({
        trigger: p.trigger, budgetTokens: budget, staleSeconds: RSI_CYCLE.STALE_SECONDS,
        minIntervalSeconds: p.trigger === 'schedule' ? RSI_CYCLE.INTERVAL_SECONDS : 0,
    });
    if (!id) return null;
    return { id, done: run(pool, cycles, { id, budget, signal: p.signal }) };
}

async function run(pool: Pool, cycles: RsiCycleRepository, p: { id: string; budget: number; signal?: AbortSignal }): Promise<void> {
    const result: CycleResult = {};
    let tokensUsed = 0;
    let status: 'completed' | 'failed' = 'completed';
    try {
        const drafted = await draftRubrics(pool, new RsiRubricRepository(pool), { tokenBudget: p.budget, signal: p.signal });
        tokensUsed += drafted.tokens;
        result.rubrics = { saved: drafted.saved, rejected: drafted.rejected, skipped_for_budget: drafted.skippedForBudget };

        const candidates = new RsiCandidateRepository(pool);
        const room = RSI_PROPOSAL.MAX_PENDING - await candidates.countPending();
        if (room <= 0) result.proposals_blocked = 'pending_full';
        else {
            result.critic_independent = await criticIsIndependent(pool);
            const proposed = await proposeCandidates(pool, candidates, {
                review: createCritic({ candidates, rejections: new RsiRejectionRepository(pool), call: criticCall(pool, RSI_CRITIC) }), cycleId: p.id, tokenBudget: p.budget - tokensUsed, limit: Math.min(room, RSI_PROPOSAL.MAX_PER_CYCLE), signal: p.signal,
            });
            tokensUsed += proposed.tokens;
            result.proposals = { saved: proposed.saved, rejected: proposed.rejected, skipped_for_budget: proposed.skippedForBudget };
            result.failed_rubrics = proposed.failedRubrics;
        }
        if (!p.signal?.aborted) {
            const sleep = await consolidateGuidance(pool, { tokenBudget: p.budget - tokensUsed, signal: p.signal });
            tokensUsed += sleep.tokens;
            result.sleep = { suggested: sleep.suggested, rejected: sleep.rejected, skipped_for_budget: sleep.skippedForBudget, skipped_for_limit: sleep.skippedForLimit, checked: sleep.checked };
        }
        if (!p.signal?.aborted) {
            const issues = await proposeIssues(pool, { tokenBudget: p.budget - tokensUsed, signal: p.signal });
            tokensUsed += issues.tokens;
            result.issues = { suggested: issues.suggested, rejected: issues.rejected, skipped_for_budget: issues.skippedForBudget, reviewed: issues.reviewed };
        }
        if (p.signal?.aborted) { status = 'failed'; result.error = 'aborted'; }
    } catch (e) {
        status = 'failed';
        result.error = 'error';
        logger.error(`사이클 ${p.id} 실패:`, e);
    }
    try {
        await cycles.finish(p.id, { status, tokensUsed, result });
        logger.info(`사이클 ${p.id} ${status} — 루브릭 ${result.rubrics?.saved ?? 0}건, 후보 ${result.proposals?.saved ?? 0}건, 토큰 ${tokensUsed}/${p.budget}`);
    } catch (e) {
        // 닫지 못한 사이클은 STALE_SECONDS 뒤에 다음 시작이 닫는다
        logger.error(`사이클 ${p.id} 결과를 기록하지 못했습니다:`, e);
    }
}

/**
 * 자동 사이클의 타이머. 증거 수집의 회차가 sync 를 부르면 RSI_ENABLED·RSI_CYCLE_ENABLED 에 맞춰 타이머를 만들거나 없앤다 — 꺼져 있는 동안에는 타이머가 없다.
 * signal 이 중단되면(종료) 타이머를 없애고 다시 만들지 않는다.
 */
export function createCycleTimer(getPool: () => Pool, signal: AbortSignal): { sync: () => void } {
    let timer: NodeJS.Timeout | null = null;
    let warned = false;
    const stop = (): void => {
        if (timer) clearInterval(timer);
        timer = null;
    };
    signal.addEventListener('abort', stop, { once: true });
    const tick = singleFlight(async () => {
        const blocked = (await cycleBlockedBy(getPool())) === 'same_model_critic';
        // 확인할 때마다 부르므로 막힌 동안 한 번만 알린다
        if (blocked && !warned) logger.warn("제안('agent')과 비평('judge') 역할이 같은 모델이라 사이클을 돌리지 않습니다 — 다른 모델을 배정하거나 RSI_ALLOW_SAME_MODEL_CRITIC=true 로 푸세요");
        warned = blocked;
        if (blocked) return;
        await (await startRsiCycle(getPool(), { trigger: 'schedule', signal }))?.done;
    }, signal,
        (e: unknown) => logger.warn(`사이클을 시작하지 못했습니다(다음 확인에 재시도): ${e instanceof Error ? e.message : String(e)}`));
    return {
        sync: () => {
            if (!getConfig().rsi.cycleEnabled || signal.aborted) stop();
            else if (!timer) {
                timer = setInterval(tick, RSI_CYCLE.CHECK_MS);
                timer.unref();
            }
        },
    };
}
