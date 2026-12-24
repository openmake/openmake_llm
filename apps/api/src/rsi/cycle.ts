/**
 * RSI 진단·제안 사이클 — 쌓인 실패 증거로 루브릭 초안을 만들고, 남은 예산으로 후보를 제안한다. 평가와 승격은 여기서 하지 않는다.
 *
 * 한 번에 하나만 돈다(rsi_cycles 의 부분 고유 인덱스). 두 단계가 쓰는 토큰의 합은 RSI_CYCLE_BUDGET_TOKENS 를 넘지 않는다.
 * RSI_ENABLED 가 꺼져 있으면 사이클도 타이머도 없다.
 *
 * @module rsi/cycle
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_CYCLE, RSI_PROPOSAL } from '../config/rsi';
import { RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import { RsiCycleRepository, type CycleResult, type CycleTrigger } from '../data/repositories/rsi-cycle-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { RsiRubricRepository } from '../data/repositories/rsi-rubric-repository';
import { singleFlight } from '../schedulers/single-flight';
import { createLogger } from '../utils/logger';
import { createCritic, criticIsIndependent } from './critic';
import { proposeCandidates } from './proposer';
import { draftRubrics } from './rubric';

const logger = createLogger('RsiCycle');

export interface StartedCycle { id: string; /** 끝까지 돌면 풀린다 — 던지지 않는다 */ done: Promise<void> }

/**
 * 사이클 하나를 시작한다. 꺼져 있거나, 이미 도는 것이 있거나, 자동 사이클의 간격이 지나지 않았으면 null.
 * budgetTokens 는 설정한 상한까지만 쓴다.
 */
export async function startRsiCycle(pool: Pool, p: { trigger: CycleTrigger; budgetTokens?: number; signal?: AbortSignal }): Promise<StartedCycle | null> {
    const config = getConfig().rsi;
    if (!config.enabled) return null;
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
        const drafted = await draftRubrics(new RsiRubricRepository(pool), { tokenBudget: p.budget, signal: p.signal });
        tokensUsed += drafted.tokens;
        result.rubrics = { saved: drafted.saved, rejected: drafted.rejected, skipped_for_budget: drafted.skippedForBudget };

        const candidates = new RsiCandidateRepository(pool);
        const room = RSI_PROPOSAL.MAX_PENDING - await candidates.countPending();
        if (room <= 0) result.proposals_blocked = 'pending_full';
        else {
            result.critic_independent = criticIsIndependent();
            if (!result.critic_independent) logger.warn("제안('agent')과 비평('judge') 역할이 같은 모델입니다 — 자기 제안을 심사하게 되므로 다른 모델을 배정하는 편이 좋습니다");
            const proposed = await proposeCandidates(candidates, {
                review: createCritic({ candidates, rejections: new RsiRejectionRepository(pool) }), cycleId: p.id, tokenBudget: p.budget - tokensUsed, limit: Math.min(room, RSI_PROPOSAL.MAX_PER_CYCLE), signal: p.signal,
            });
            tokensUsed += proposed.tokens;
            result.proposals = { saved: proposed.saved, rejected: proposed.rejected, skipped_for_budget: proposed.skippedForBudget };
            result.failed_rubrics = proposed.failedRubrics;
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
 * 자동 사이클의 타이머. 증거 수집의 회차가 sync 를 부르면 RSI_ENABLED 에 맞춰 타이머를 만들거나 없앤다 — 꺼져 있는 동안에는 타이머가 없다.
 * signal 이 중단되면(종료) 타이머를 없애고 다시 만들지 않는다.
 */
export function createCycleTimer(getPool: () => Pool, signal: AbortSignal): { sync: () => void } {
    let timer: NodeJS.Timeout | null = null;
    const stop = (): void => {
        if (timer) clearInterval(timer);
        timer = null;
    };
    signal.addEventListener('abort', stop, { once: true });
    const tick = singleFlight(async () => { await (await startRsiCycle(getPool(), { trigger: 'schedule', signal }))?.done; }, signal,
        (e: unknown) => logger.warn(`사이클을 시작하지 못했습니다(다음 확인에 재시도): ${e instanceof Error ? e.message : String(e)}`));
    return {
        sync: () => {
            if (!getConfig().rsi.enabled || signal.aborted) stop();
            else if (!timer) {
                timer = setInterval(tick, RSI_CYCLE.CHECK_MS);
                timer.unref();
            }
        },
    };
}
