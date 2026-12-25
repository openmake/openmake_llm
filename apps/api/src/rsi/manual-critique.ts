/**
 * 직접 쓴 후보의 비평 — 사이클이 낸 후보와 같은 비평가(rsi/critic)를 부르고 결과를 후보의 출처(rsi_manual_rubrics)에 적는다.
 * passed 가 아니면 게이트가 통과시키지 않고, 승인 SQL 도 받지 않는다. 쓸 때 한 번 돌리고, 그때 모델이 없었으면 "비평 돌리기" 나 판정할 때 돌린다.
 *
 * 사이클의 비평과 다른 것은 셋이다.
 *   · 수집·사이클이 꺼져 있거나 두 역할이 같은 모델이어도 돌린다 — 쓴 이가 사람이라 자기 글을 심사하는 일이 아니다
 *   · 토큰을 사이클과 따로 센다. 지난 24시간에 쓴 것이 상한(RSI_MANUAL_CRITIQUE_DAILY_TOKENS)에 닿으면 부르지 않는다
 *   · 물려도 거부 원장에 적지 않는다 — 잘못 적은 글 하나가 사이클이 낼 같은 글까지 막지 않게
 *
 * @module rsi/manual-critique
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { getModelForRole } from '../config/model-roles';
import { RSI_CRITIC, RSI_MANUAL } from '../config/rsi';
import { RsiCandidateRepository, type ProposableRubric } from '../data/repositories/rsi-candidate-repository';
import { RsiManualRepository } from '../data/repositories/rsi-manual-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { estimateTokens } from '../llm/model-pool';
import { createLogger } from '../utils/logger';
import { PENDING_STATUSES, type CandidateRecord, type CritiqueResult } from './candidate-types';
import { createCritic, criticCall } from './critic';
import { refused } from './conflict';
import type { RsiLlmCall } from './llm-json';

const logger = createLogger('RsiManualCritique');

/** 비평하지 못한 까닭 — 물린 것과 다르다 */
export type CritiqueMissing = 'no_model' | 'daily_budget' | 'no_answer';
export type ManualCritique =
    | { result: 'passed'; tokens: number }
    | { result: 'rejected'; tokens: number; reasons: string[]; matched: string[] }
    | { result: null; tokens: number; missing: CritiqueMissing };

/** 비평할 모델이 배정돼 있는가 */
export const criticAssigned = (): boolean => getModelForRole('judge') !== '';

/** 글 하나를 비평한다. 아무것도 저장하지 않는다. 모델이 없으면 모델을 쓰지 않는 검사(과적합 문구·겹침)만 하고 result 는 null 이다 */
export async function critiqueManual(pool: Pool, candidate: Omit<CandidateRecord, 'rubricId'> & { rubricId: string | null }, rubric: ProposableRubric, p: { /** 견주지 않을 지침 */ ignore?: readonly string[]; call?: RsiLlmCall } = {}): Promise<ManualCritique> {
    const repo = new RsiManualRepository(pool);
    const dailyLimit = getConfig().rsi.manualCritiqueDailyTokens;
    let missing: CritiqueMissing = 'no_answer';
    const ask = p.call ?? criticCall(RSI_MANUAL.CRITIC);
    const call: RsiLlmCall = async (messages, signal) => {
        const most = estimateTokens(messages.system) + estimateTokens(messages.user) + RSI_CRITIC.MAX_OUTPUT_TOKENS;
        const reserved = await repo.reserveCritique(most, dailyLimit);
        if (!reserved) {
            missing = 'daily_budget';
            throw new Error('직접 쓴 후보의 비평에 쓸 하루 예산이 남지 않았습니다');
        }
        // 답하지 못한 호출은 얼마를 썼는지 알 수 없어 잡아 둔 것을 그대로 센다
        const answer = await ask(messages, signal);
        await repo.settleCritique(reserved, answer.tokens ?? most);
        return answer;
    };
    const withoutModel = !criticAssigned();
    const critic = createCritic({ candidates: new RsiCandidateRepository(pool), rejections: new RsiRejectionRepository(pool), ignore: p.ignore, call, withoutModel, remember: false });
    const review = await critic(candidate, rubric, { tokenBudget: dailyLimit });
    if (review.verdict === 'reject') return { result: 'rejected', tokens: review.tokens, reasons: review.reasons, matched: review.matched ?? [] };
    if (review.verdict === 'pass') return withoutModel ? { result: null, tokens: 0, missing: 'no_model' } : { result: 'passed', tokens: review.tokens };
    return { result: null, tokens: review.tokens, missing: review.reason === 'budget' ? 'daily_budget' : missing };
}

/**
 * 저장된 후보를 비평하고 결과를 남긴다. 이미 비평했거나 직접 쓴 것이 아니면 그 결과를 돌려주고 모델을 부르지 않는다.
 * 물려도 후보를 닫지는 않는다 — 판정하면 게이트가 물리고, 관리자가 바로 물릴 수도 있다.
 */
export async function critiqueCandidate(pool: Pool, candidateId: string, deps: { call?: RsiLlmCall } = {}): Promise<{ critique: CritiqueResult | null; reasons: string[]; missing: CritiqueMissing | null; ran: boolean }> {
    const repo = new RsiManualRepository(pool);
    const stored = await repo.get(candidateId);
    if (!stored) return { critique: 'passed', reasons: [], missing: null, ran: false };
    if (stored.critique !== null) return { critique: stored.critique, reasons: [], missing: null, ran: false };
    if (!(PENDING_STATUSES as readonly string[]).includes(stored.status)) throw refused(`이미 결정됐거나 기한이 지난 후보입니다(${stored.status})`);
    const done = await critiqueManual(pool, stored.candidate, stored.rubric, { ignore: [`candidate:${candidateId}`], ...deps });
    if (done.result === null) {
        logger.warn(`후보 ${candidateId} 를 비평하지 못했습니다(${done.missing})`);
        return { critique: null, reasons: [], missing: done.missing, ran: false };
    }
    const reasons = done.result === 'rejected' ? done.reasons : [];
    if (!(await repo.recordCritique(stored.rubric.id, done.result, reasons))) return critiqueCandidate(pool, candidateId, deps);
    logger.info(`후보 ${candidateId} 비평: ${done.result}${reasons.length ? `(${reasons.join(', ')})` : ''}`);
    return { critique: done.result, reasons, missing: null, ran: true };
}
