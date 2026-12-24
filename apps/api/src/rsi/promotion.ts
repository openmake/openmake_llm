/**
 * 승격의 상태 전이 — approved → canary(admin → opt_in → all) → active, 한 단계씩 되돌릴 수 있고, 어느 단계에서든 demoted.
 *
 * 승인하고 넓히는 것은 관리자만 한다. 저장소의 SQL 이 계정의 역할을 확인하므로 스케줄러나 설정(RSI_AUTO_PROMOTE)으로는 단계가 올라가지 않는다.
 * 강등은 자동으로도 할 수 있다. 강등한 제안은 거부 원장에 남겨 다시 올라오지 않게 한다. 되돌리기(rollback)는 좁히기만 하고 원장에 남기지 않는다.
 *
 * @module rsi/promotion
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_CANARY_STAGE_ORDER, RSI_REASON_MAX_CHARS, type RsiCanaryStage } from '../config/rsi';
import { RSI_MEASURABLE_KINDS } from '../config/rsi-gate';
import { RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import { RsiPromotionRepository, type PromotionRow } from '../data/repositories/rsi-promotion-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { AppError } from '../utils/error-handler';
import { createLogger } from '../utils/logger';
import { clearGuidanceCache, GUIDANCE_SCOPE_TYPES } from './guidance';

const logger = createLogger('RsiPromotion');

export type PromotionStage = 'approved' | 'canary' | 'active' | 'demoted';
export interface PromotionStep { stage: PromotionStage; canaryStage: RsiCanaryStage | null }

/** PURE: 한 단계 넓힌 자리. 더 넓힐 수 없으면 null — 전체 적용(active)은 설정한 카나리 단계에 all 이 있어야 갈 수 있다 */
export function nextStep(current: PromotionStep, stages: readonly RsiCanaryStage[]): PromotionStep | null {
    if (current.stage === 'approved') return { stage: 'canary', canaryStage: stages[0] };
    if (current.stage !== 'canary' || !current.canaryStage) return null;
    if (current.canaryStage === 'all') return { stage: 'active', canaryStage: null };
    const reached = RSI_CANARY_STAGE_ORDER.indexOf(current.canaryStage);
    const wider = stages.find((s) => RSI_CANARY_STAGE_ORDER.indexOf(s) > reached);
    return wider ? { stage: 'canary', canaryStage: wider } : null;
}

/** PURE: 한 단계 좁힌 자리. 더 좁힐 수 없으면(승인만 된 상태) null — 적용을 그만두는 것은 강등이다 */
export function previousStep(current: PromotionStep, stages: readonly RsiCanaryStage[]): PromotionStep | null {
    if (current.stage === 'active') return { stage: 'canary', canaryStage: stages[stages.length - 1] };
    if (current.stage !== 'canary' || !current.canaryStage) return null;
    const reached = RSI_CANARY_STAGE_ORDER.indexOf(current.canaryStage);
    const narrower = stages.filter((s) => RSI_CANARY_STAGE_ORDER.indexOf(s) < reached).at(-1);
    return narrower ? { stage: 'canary', canaryStage: narrower } : { stage: 'approved', canaryStage: null };
}

const stepOf = (row: PromotionRow): PromotionStep => ({ stage: row.stage, canaryStage: row.canary_stage });
/** 단계의 이름 — `approved`, `canary:admin`, `active` … API 와 로그가 같은 이름을 쓴다 */
export const stepName = (step: PromotionStep): string => (step.canaryStage ? `${step.stage}:${step.canaryStage}` : step.stage);

async function load(repo: RsiPromotionRepository, id: string): Promise<PromotionRow> {
    const row = await repo.get(id);
    if (!row) throw new AppError('승격 기록을 찾을 수 없습니다', 404);
    return row;
}

/** 게이트를 통과한 후보를 승인한다. 아직 누구에게도 적용되지 않는다 — advancePromotion 으로 카나리를 시작한다. */
export async function approveCandidate(pool: Pool, p: { candidateId: string; approver: string; /** 승인자가 본 상세의 review_hash */ reviewHash: string; reason?: string }): Promise<string> {
    const id = await new RsiPromotionRepository(pool).approve({ ...p, kinds: RSI_MEASURABLE_KINDS, scopeTypes: GUIDANCE_SCOPE_TYPES, ttlDays: getConfig().rsi.candidateTtlDays });
    if (!id) throw new AppError('승인할 수 없습니다 — 관리자가, 게이트를 통과해 승인을 기다리는 후보만 승인할 수 있습니다. 화면을 연 뒤 후보나 판정이 바뀌었으면 다시 불러온 뒤 결정하세요', 409);
    clearGuidanceCache();
    logger.info(`후보 ${p.candidateId} 승인(승격 ${id})`);
    return id;
}

/** 한 단계 옮긴다. to 를 주면 옮길 자리가 그것일 때만 옮긴다 — 화면이 본 단계에서 바뀌었거나 단추를 두 번 눌러도 두 단계를 가지 않는다. */
async function shift(pool: Pool, p: StepChange, pick: typeof nextStep, blocked: (from: string) => string): Promise<PromotionStep> {
    const repo = new RsiPromotionRepository(pool);
    const from = stepOf(await load(repo, p.id));
    const to = pick(from, getConfig().rsi.canaryStages);
    if (!to) throw new AppError(blocked(stepName(from)), 409);
    if (p.to !== undefined && p.to !== stepName(to)) throw new AppError(`그사이 단계가 바뀌었습니다(지금 ${stepName(from)}) — 다시 불러온 뒤 결정하세요`, 409);
    if (!(await repo.move({ ...p, from, to }))) throw new AppError('단계를 옮길 수 없습니다 — 관리자만 할 수 있고, 그사이 단계가 바뀌었거나 만료됐을 수 있습니다', 409);
    clearGuidanceCache();
    logger.info(`승격 ${p.id}: ${stepName(from)} → ${stepName(to)}`);
    return to;
}

export interface StepChange { id: string; by: string; reason?: string; /** 옮길 자리의 이름(stepName) */ to?: string }

/** 한 단계 넓힌다. 새 단계를 돌려준다. */
export const advancePromotion = (pool: Pool, p: StepChange): Promise<PromotionStep> =>
    shift(pool, p, nextStep, (from) => `더 넓힐 수 없습니다(${from}) — 전체에 적용하려면 RSI_CANARY_STAGES 에 all 이 있어야 합니다`);

/** 한 단계 좁힌다. 대상에서 빠진 사용자에게는 강등과 같은 때에 빠지고, 다시 넓힐 수 있다. */
export const rollbackPromotion = (pool: Pool, p: StepChange): Promise<PromotionStep> =>
    shift(pool, p, previousStep, (from) => `더 좁힐 수 없습니다(${from}) — 적용을 그만두려면 강등하세요`);

/** 적용을 멈춘다. 다음 채팅부터 빠지고, 도는 작업에서는 다음 턴에 빠진다. */
export async function demotePromotion(pool: Pool, p: { id: string; by: string; reason: string }): Promise<void> {
    const repo = new RsiPromotionRepository(pool);
    const row = await load(repo, p.id);
    const from = stepOf(row);
    // 이미 강등됐으면 원장만 다시 확인한다 — 앞선 호출이 원장을 적기 전에 끊겼을 수 있다
    if (from.stage !== 'demoted' && !(await repo.move({ ...p, reason: p.reason.slice(0, RSI_REASON_MAX_CHARS), from, to: { stage: 'demoted', canaryStage: null } }))) {
        throw new AppError('강등하지 못했습니다 — 그사이 단계가 바뀌었거나 이미 만료됐습니다', 409);
    }
    clearGuidanceCache();
    logger.info(`승격 ${p.id} 강등(${stepName(from)} 에서)`);
    const candidate = await new RsiCandidateRepository(pool).getForGate(row.candidate_id);
    if (candidate) await new RsiRejectionRepository(pool).record({ ...candidate, stage: 'admin', reasons: ['demoted'], snapshot: { promotion: p.id, note: p.reason } });
}
