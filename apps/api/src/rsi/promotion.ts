/**
 * 승격의 상태 전이 — approved → canary(admin → opt_in → all) → active, 어느 단계에서든 demoted.
 *
 * 승인하고 넓히는 것은 관리자만 한다. 저장소의 SQL 이 계정의 역할을 확인하므로 스케줄러나 설정(RSI_AUTO_PROMOTE)으로는 단계가 올라가지 않는다.
 * 강등은 자동으로도 할 수 있다. 강등한 제안은 거부 원장에 남겨 다시 올라오지 않게 한다.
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

const stepOf = (row: PromotionRow): PromotionStep => ({ stage: row.stage, canaryStage: row.canary_stage });
const nameOf = (step: PromotionStep): string => (step.canaryStage ? `${step.stage}:${step.canaryStage}` : step.stage);

async function load(repo: RsiPromotionRepository, id: string): Promise<PromotionRow> {
    const row = await repo.get(id);
    if (!row) throw new AppError('승격 기록을 찾을 수 없습니다', 404);
    return row;
}

/** 게이트를 통과한 후보를 승인한다. 아직 누구에게도 적용되지 않는다 — advancePromotion 으로 카나리를 시작한다. */
export async function approveCandidate(pool: Pool, p: { candidateId: string; approver: string }): Promise<string> {
    const id = await new RsiPromotionRepository(pool).approve({ ...p, kinds: RSI_MEASURABLE_KINDS, scopeTypes: GUIDANCE_SCOPE_TYPES, ttlDays: getConfig().rsi.candidateTtlDays });
    if (!id) throw new AppError('승인할 수 없습니다 — 관리자가, 게이트를 통과해 승인을 기다리는 후보만 승인할 수 있습니다', 409);
    clearGuidanceCache();
    logger.info(`후보 ${p.candidateId} 승인(승격 ${id})`);
    return id;
}

/** 한 단계 넓힌다. 새 단계를 돌려준다. */
export async function advancePromotion(pool: Pool, p: { id: string; by: string }): Promise<PromotionStep> {
    const repo = new RsiPromotionRepository(pool);
    const from = stepOf(await load(repo, p.id));
    const to = nextStep(from, getConfig().rsi.canaryStages);
    if (!to) throw new AppError(`더 넓힐 수 없습니다(${nameOf(from)}) — 전체에 적용하려면 RSI_CANARY_STAGES 에 all 이 있어야 합니다`, 409);
    if (!(await repo.move({ ...p, from, to }))) throw new AppError('단계를 넓힐 수 없습니다 — 관리자만 할 수 있고, 그사이 단계가 바뀌었거나 만료됐을 수 있습니다', 409);
    clearGuidanceCache();
    logger.info(`승격 ${p.id}: ${nameOf(from)} → ${nameOf(to)}`);
    return to;
}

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
    logger.info(`승격 ${p.id} 강등(${nameOf(from)} 에서)`);
    const candidate = await new RsiCandidateRepository(pool).getForGate(row.candidate_id);
    if (candidate) await new RsiRejectionRepository(pool).record({ ...candidate, stage: 'admin', reasons: ['demoted'], snapshot: { promotion: p.id } });
}
