/**
 * 직접 쓴 후보의 비평 — 사이클이 낸 후보와 같은 비평가(rsi/critic)를 부르고 결과를 후보의 출처(rsi_manual_rubrics)에 적는다.
 * passed 가 아니면 게이트가 통과시키지 않고, 승인 SQL 도 받지 않는다. 쓸 때 한 번 돌리고, 그때 모델이 없었으면 "비평 돌리기" 나 판정할 때 돌린다.
 * 비평의 결과를 저장하는 곳은 이 파일뿐이다. 글을 받는 쪽(rsi/manual)은 제안 모델에게 주는 글에 닿아 Ring 0 에 등록할 수 없어, 무엇을 비평했고 답이 무엇이었는지를 맡기지 않는다.
 *
 * 사이클의 비평과 다른 것은 넷이다.
 *   · 수집·사이클이 꺼져 있거나 두 역할이 같은 모델이어도 돌린다 — 쓴 이가 사람이라 자기 글을 심사하는 일이 아니다
 *   · 토큰을 사이클과 따로 센다. 지난 24시간에 쓴 것이 상한(RSI_MANUAL_CRITIQUE_DAILY_TOKENS, 관리자 한 명은 그 절반)에 닿으면 부르지 않는다
 *   · 물려도 거부 원장에 적지 않는다 — 잘못 적은 글 하나가 사이클이 낼 같은 글까지 막지 않게. 대신 모델이 물린 글은 하루 동안 다시 받지 않는다 —
 *     모델의 답은 부를 때마다 조금씩 달라, 같은 글을 통과할 때까지 되풀이해 낼 수 있다
 *   · 같은 글은 한 번에 하나만 비평한다(rsi_manual_checks) — 단추를 두 번 누르거나 판정과 겹쳐도 모델을 두 번 부르지 않는다
 *
 * @module rsi/manual-critique
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_CRITIC, RSI_MANUAL, RSI_PROPOSAL } from '../config/rsi';
import { RsiCandidateRepository, type ProposableRubric } from '../data/repositories/rsi-candidate-repository';
import { RsiManualRepository, type ManualBlock, type ManualCandidate } from '../data/repositories/rsi-manual-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import type { TransactionClient } from '../data/retry-wrapper';
import { estimateTokens } from '../llm/model-pool';
import { createLogger } from '../utils/logger';
import { authorTag } from './author-tag';
import { candidateHash, PENDING_STATUSES, rejectionHashes, type CandidateRecord, type CritiqueResult } from './candidate-types';
import { createCritic, criticCall } from './critic';
import { refused } from './conflict';
import { assertKillSwitchReleased } from './kill-switch';
import type { RsiLlmCall } from './llm-json';
import { criticAssigned } from './role-model';

const logger = createLogger('RsiManualCritique');

/** 비평하지 못한 까닭 — 물린 것과 다르다. running 은 다른 요청이 이 글을 비평하고 있는 것 */
export type CritiqueMissing = 'no_model' | 'daily_budget' | 'admin_budget' | 'no_answer' | 'running';
type ManualCritique =
    | { result: 'passed'; tokens: number }
    | { result: 'rejected'; tokens: number; reasons: string[]; matched: string[] }
    | { result: null; tokens: number; missing: CritiqueMissing };
/** 비평 모델을 부르는 길 — 시험이 넣는다 */
export interface CritiqueDeps { call?: RsiLlmCall }

type Critiqued = Omit<CandidateRecord, 'rubricId'> & { /** 아직 저장하지 않은 루브릭이면 null */ rubricId: string | null };
type Asked = { /** 비평을 시킨 관리자 — 그 사람의 하루 몫에서 센다 */ by: string; /** 견주지 않을 지침 */ ignore?: readonly string[] } & CritiqueDeps;
/** 글 하나를 비평한다. 아무것도 저장하지 않는다. 모델이 없으면 모델을 쓰지 않는 검사(과적합 문구·겹침)만 하고 result 는 null 이다 */
type Critique = (candidate: Critiqued, rubric: ProposableRubric) => Promise<ManualCritique>;

/**
 * 같은 글(hash)을 한 번에 하나만 다룬다 — run 이 critique 를 부르고 그 결과를 저장할 때까지 같은 글의 다른 비평이 끼어들지 못한다.
 * 다른 요청이 다루고 있으면 running, 하루 안에 비평 모델이 물린 글이면 refused 를 돌려주고 run 을 부르지 않는다.
 */
async function critiqueOnce<T extends object>(pool: Pool, hash: string, p: Asked, run: (critique: Critique) => Promise<T>): Promise<T | 'running' | 'refused'> {
    const repo = new RsiManualRepository(pool);
    const claim = await repo.claimCheck(hash, RSI_MANUAL.CHECK_STALE_SECONDS);
    if (claim !== 'claimed') return claim;
    let refusedByModel = false;
    try {
        return await run(async (candidate, rubric) => {
            const review = await ask(pool, repo, candidate, rubric, p);
            // 모델을 부르지 않는 검사에서 물린 것은 다시 내도 같은 답이라 적지 않는다
            refusedByModel = review.result === 'rejected' && review.tokens > 0;
            return review;
        });
    } finally {
        // 자리를 비우지 못해도 시간이 지나면 풀린다 — 비평의 결과를 이 실패로 덮지 않는다
        await repo.finishCheck(hash, refusedByModel).catch((e: unknown) => logger.warn(`비평의 끝을 적지 못했습니다: ${e instanceof Error ? e.message : String(e)}`));
    }
}

async function ask(pool: Pool, repo: RsiManualRepository, candidate: Critiqued, rubric: ProposableRubric, p: Asked): Promise<ManualCritique> {
    const dailyLimit = getConfig().rsi.manualCritiqueDailyTokens;
    const budget = { tag: authorTag(p.by), dailyLimit, adminLimit: Math.floor(dailyLimit * RSI_MANUAL.ADMIN_SHARE) };
    let missing: CritiqueMissing = 'no_answer';
    const send = p.call ?? criticCall(pool, RSI_MANUAL.CRITIC);
    const call: RsiLlmCall = async (messages, signal) => {
        const most = estimateTokens(messages.system) + estimateTokens(messages.user) + RSI_CRITIC.MAX_OUTPUT_TOKENS;
        const reserved = await repo.reserveCritique(most, budget);
        if (typeof reserved === 'string') {
            missing = reserved;
            throw new Error('직접 쓴 후보의 비평에 쓸 하루 예산이 남지 않았습니다');
        }
        // 답하지 못한 호출은 얼마를 썼는지 알 수 없어 잡아 둔 것을 그대로 센다
        const answer = await send(messages, signal);
        await repo.settleCritique(reserved.id, answer.tokens ?? most);
        return answer;
    };
    const withoutModel = !(await criticAssigned(pool));
    const critic = createCritic({ candidates: new RsiCandidateRepository(pool), rejections: new RsiRejectionRepository(pool), ignore: p.ignore, call, withoutModel, remember: false });
    const review = await critic(candidate, rubric, { tokenBudget: dailyLimit });
    if (review.verdict === 'reject') return { result: 'rejected', tokens: review.tokens, reasons: review.reasons, matched: review.matched ?? [] };
    if (review.verdict === 'pass') return withoutModel ? { result: null, tokens: 0, missing: 'no_model' } : { result: 'passed', tokens: review.tokens };
    return { result: null, tokens: review.tokens, missing: review.reason === 'budget' ? 'daily_budget' : missing };
}

/** 저장할 글 — 해시와 비평에 든 토큰은 저장할 때 셈한다 */
export type WrittenCandidate = Omit<ManualCandidate, 'budgetUsed' | 'candidateHash'>;
/** 저장한 후보, 또는 저장하지 않은 까닭 */
export type SavedCandidate =
    | { id: string; critique: CritiqueResult | null }
    | { refused: 'not_admin' | 'rejected_before' | 'refused_recently' }
    | { refused: 'critique_rejected'; reasons: string[]; matched: string[] }
    | { refused: 'not_critiqued'; missing: Exclude<CritiqueMissing, 'no_model'> }
    | { refused: 'blocked'; block: ManualBlock };

/**
 * 직접 쓴 글을 비평하고, 물리지 않았으면 그 결과와 함께 초안으로 저장한다. 비평할 모델이 없을 때만 비평하지 않은 채로(critique 가 null) 저장한다.
 * onCreated 는 저장과 같은 트랜잭션(tx)에서 돈다 — 던지면 후보도 남지 않는다.
 */
export async function saveCritiqued(
    pool: Pool, written: WrittenCandidate, rubric: ProposableRubric,
    p: { by: string; onCreated: (id: string, critique: CritiqueResult | null, tx: TransactionClient) => Promise<void> },
): Promise<SavedCandidate> {
    const repo = new RsiManualRepository(pool);
    const limits = { maxPending: RSI_PROPOSAL.MAX_PENDING, maxOpenPerScope: RSI_PROPOSAL.MAX_OPEN_PER_SCOPE };
    const draft: ManualCandidate = { ...written, budgetUsed: 0, candidateHash: candidateHash(written) };
    // 물린 글은 같은 글의 후보가 남아 있기도 하다 — "이미 있다" 보다 "이미 물렸다" 가 맞는 까닭이다
    if (await new RsiRejectionRepository(pool).has(rejectionHashes(written))) return { refused: 'rejected_before' };
    const saved = await critiqueOnce<SavedCandidate>(pool, draft.candidateHash, { by: p.by }, async (critique) => {
        const full = await repo.blockedBy(draft, limits);
        if (full) return { refused: 'blocked', block: full };
        const review = await critique({ ...draft, rubricId: null, cycleId: null, parentVersion: null, generatorModel: null }, rubric);
        if (review.result === 'rejected') return { refused: 'critique_rejected', reasons: review.reasons, matched: review.matched };
        if (review.result === null && review.missing !== 'no_model') return { refused: 'not_critiqued', missing: review.missing };
        // 비평이 도는 사이에 누가 멈췄을 수 있다
        await assertKillSwitchReleased();
        const inserted = await repo.insert({ ...draft, budgetUsed: review.tokens }, {
            by: p.by, tag: authorTag(p.by), behavior: rubric.behavior, boundary: rubric.boundary, critique: review.result, ttlDays: getConfig().rsi.candidateTtlDays, ...limits,
            onCreated: (id, tx) => p.onCreated(id, review.result, tx),
        });
        if (!inserted) return { refused: 'not_admin' };
        return 'blocked' in inserted ? { refused: 'blocked', block: inserted.blocked } : { id: inserted.id, critique: review.result };
    });
    if (saved === 'running') return { refused: 'not_critiqued', missing: 'running' };
    return saved === 'refused' ? { refused: 'refused_recently' } : saved;
}

export interface CandidateCritique { critique: CritiqueResult | null; reasons: string[]; missing: CritiqueMissing | null; /** 이 호출이 비평을 돌렸는가 */ ran: boolean }

/**
 * 저장된 후보를 비평하고 결과를 남긴다. 이미 비평했거나 직접 쓴 것이 아니면 그 결과를 돌려주고 모델을 부르지 않는다.
 * 물려도 후보를 닫지는 않는다 — 판정하면 게이트가 물리고, 관리자가 바로 물릴 수도 있다.
 */
export async function critiqueCandidate(pool: Pool, candidateId: string, p: { by: string } & CritiqueDeps): Promise<CandidateCritique> {
    const repo = new RsiManualRepository(pool);
    const known = (critique: CritiqueResult | null | undefined, missing: CritiqueMissing | null = null): CandidateCritique => ({ critique: critique ?? null, reasons: [], missing, ran: false });
    const stored = await repo.get(candidateId);
    if (!stored) return known('passed');
    if (stored.critique !== null) return known(stored.critique);
    if (!(PENDING_STATUSES as readonly string[]).includes(stored.status)) throw refused(`이미 결정됐거나 기한이 지난 후보입니다(${stored.status})`);
    const settled = await critiqueOnce(pool, stored.candidate.candidateHash, { ...p, ignore: [`candidate:${candidateId}`] }, async (critique) => {
        // 읽은 뒤 맡기 전에 다른 요청이 비평을 끝냈을 수 있다
        const already = (await repo.get(candidateId))?.critique;
        if (already) return known(already);
        const done = await critique(stored.candidate, stored.rubric);
        if (done.result === null) {
            logger.warn(`후보 ${candidateId} 를 비평하지 못했습니다(${done.missing})`);
            return known(null, done.missing);
        }
        const reasons = done.result === 'rejected' ? done.reasons : [];
        await repo.recordCritique(stored.rubric.id, done.result, reasons);
        logger.info(`후보 ${candidateId} 비평: ${done.result}${reasons.length ? `(${reasons.join(', ')})` : ''}`);
        return { critique: done.result, reasons, missing: null, ran: true };
    });
    if (typeof settled !== 'string') return settled;
    const now = (await repo.get(candidateId))?.critique;
    return now ? known(now) : known(null, 'running');
}
