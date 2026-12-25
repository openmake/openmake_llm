/**
 * 승격의 상태 전이 — approved → canary(admin → opt_in → all) → active, 한 단계씩 되돌릴 수 있고, 어느 단계에서든 demoted.
 * 적용 중인 것은 단계를 둔 채 멈출 수 있다(paused_at). 멈추는 것은 자동으로도 하지만 다시 적용하는 것은 관리자만 한다.
 *
 * 승인하고 넓히는 것은 관리자만 한다. 저장소의 SQL 이 계정의 역할을 확인하므로 스케줄러나 설정(RSI_AUTO_PROMOTE)으로는 단계가 올라가지 않는다.
 * 강등은 자동으로도 할 수 있다. 강등한 제안은 거부 원장에 남겨 다시 올라오지 않게 한다. 되돌리기(rollback)는 좁히기만 하고 원장에 남기지 않는다.
 * kill-switch 가 켜져 있으면 승인·넓히기·재개를 받지 않는다. 좁히고 내리는 것은 언제나 된다.
 * 주입이 꺼져 있으면 승인은 받지만 넓히지 못한다 — 아무에게도 실리지 않고 감시도 돌지 않는 동안 단계만 올라가면, 켜는 순간 겪어 보지 않은 지침이 모두에게 실린다.
 *
 * @module rsi/promotion
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_CANARY_STAGE_ORDER, RSI_REASON_MAX_CHARS, type RsiCanaryStage } from '../config/rsi';
import { RSI_GATE_VERSION, RSI_MEASURABLE_KINDS } from '../config/rsi-gate';
import { RsiPromotionRepository, type PromotionRow } from '../data/repositories/rsi-promotion-repository';
import type { RejectionStage } from '../data/repositories/rsi-rejection-repository';
import { AppError } from '../utils/error-handler';
import { createLogger } from '../utils/logger';
import { authorTag } from './author-tag';
import type { PublicObserved } from './canary-rules';
import { refused, rsiConflict } from './conflict';
import { readRing0Hash } from './gate-runner';
import { clearGuidanceCache, GUIDANCE_SCOPE_TYPES } from './guidance';
import { assertKillSwitchReleased, isInjectionOff } from './kill-switch';

const logger = createLogger('RsiPromotion');

export type PromotionStage = 'approved' | 'canary' | 'active' | 'demoted';
export interface PromotionStep { stage: PromotionStage; canaryStage: RsiCanaryStage | null }

/** PURE: 한 단계 넓힌 자리. 더 넓힐 수 없으면 null — 전체 적용(active)은 설정한 카나리 단계에 all 이 있어야 갈 수 있다 */
export function nextStep(current: PromotionStep, stages: readonly RsiCanaryStage[]): PromotionStep | null {
    if (current.stage === 'approved') return { stage: 'canary', canaryStage: stages[0] };
    if (current.stage !== 'canary' || !current.canaryStage) return null;
    if (current.canaryStage === 'all') return stages.includes('all') ? { stage: 'active', canaryStage: null } : null;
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
    await assertKillSwitchReleased();
    const ring0Hash = await readRing0Hash();
    if (!ring0Hash) throw rsiConflict('judgment_outdated', '승인할 수 없습니다 — Ring 0 매니페스트를 읽지 못해 판정이 지금 것인지 확인할 수 없습니다');
    const id = await new RsiPromotionRepository(pool).approve({
        ...p, approverTag: authorTag(p.approver), kinds: RSI_MEASURABLE_KINDS, scopeTypes: GUIDANCE_SCOPE_TYPES, ttlDays: getConfig().rsi.candidateTtlDays, gateVersion: RSI_GATE_VERSION, ring0Hash, secondApprover: getConfig().rsi.manualSecondApprover,
    });
    if (!id) {
        throw refused('승인할 수 없습니다 — 관리자가, 게이트를 통과해 승인을 기다리는 후보만 승인할 수 있습니다. 화면을 연 뒤 후보나 판정이 바뀌었으면 다시 불러온 뒤 결정하세요. 판정한 뒤에 게이트 규칙이나 Ring 0 이 바뀌었으면 다시 재야 합니다. 직접 쓴 후보는 비평을 통과해야 하고, 그 글을 만든 관리자가 아닌 다른 관리자가 승인합니다. 올린 관리자의 계정이 지워졌으면 다시 써서 올려야 합니다');
    }
    clearGuidanceCache();
    logger.info(`후보 ${p.candidateId} 승인(승격 ${id})`);
    return id;
}

/**
 * 통과한 판정이 낡은 후보를 닫고, 같은 글의 초안을 새로 만들어 처음부터 다시 재게 한다. 새 후보의 id 를 돌려준다.
 * 물리는 것과 달리 거부 원장에 남지 않는다. 낡았는지는 관리자의 말이 아니라 판정 기록으로 확인한다.
 */
export async function remeasureCandidate(pool: Pool, p: { candidateId: string; by: string; reason: string }): Promise<string> {
    const ring0Hash = await readRing0Hash();
    const id = ring0Hash && await new RsiPromotionRepository(pool).remeasure({ ...p, ttlDays: getConfig().rsi.candidateTtlDays, gateVersion: RSI_GATE_VERSION, ring0Hash });
    if (!id) throw refused('다시 잴 후보가 아닙니다 — 게이트를 통과했지만 그 뒤에 게이트 규칙이나 Ring 0 이 바뀐 후보만 관리자가 다시 재게 할 수 있습니다');
    logger.info(`후보 ${p.candidateId} 의 판정이 낡아 새 후보 ${id} 로 다시 잰다`);
    return id;
}

/** 한 단계 옮긴다. to 를 주면 옮길 자리가 그것일 때만 옮긴다 — 화면이 본 단계에서 바뀌었거나 단추를 두 번 눌러도 두 단계를 가지 않는다. */
async function shift(pool: Pool, p: StepChange, pick: typeof nextStep, blocked: (from: string) => string): Promise<PromotionStep> {
    const repo = new RsiPromotionRepository(pool);
    const widens = pick === nextStep;
    if (widens) await assertKillSwitchReleased();
    const row = await load(repo, p.id);
    const from = stepOf(row);
    if (widens && row.paused_at) throw rsiConflict('paused', '멈춰 둔 지침은 넓힐 수 없습니다 — 먼저 재개하거나 강등하세요');
    const to = pick(from, getConfig().rsi.canaryStages);
    if (!to) throw from.stage === 'demoted' ? rsiConflict('already_decided', '이미 강등한 지침입니다') : rsiConflict(widens ? 'widest' : 'narrowest', blocked(stepName(from)));
    if (widens && isInjectionOff(row.surface)) {
        const flags = row.surface === 'code_agent' ? 'RSI_ENABLED, RSI_INJECTION_ENABLED, RSI_CODE_AGENT_SURFACE_ENABLED' : 'RSI_ENABLED 와 RSI_INJECTION_ENABLED';
        throw rsiConflict('injection_off', `지침을 싣는 것이 꺼져 있어 넓힐 수 없습니다 — ${flags} 를 켠 뒤 넓히세요`);
    }
    if (p.to !== undefined && p.to !== stepName(to)) throw rsiConflict('changed', `그사이 단계가 바뀌었습니다(지금 ${stepName(from)}) — 다시 불러온 뒤 결정하세요`);
    if (!(await repo.move({ ...p, from, to, widens }))) throw refused('단계를 옮길 수 없습니다 — 관리자만 할 수 있고, 그사이 단계가 바뀌었거나 만료됐을 수 있습니다');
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

/** 자동으로 내리거나 멈춘 때의 까닭 코드와 수치 — 이력에 함께 남겨 화면이 제 말로 적게 한다. reason 은 로그와 감사 기록의 문장이다 */
interface Measured { reasons?: readonly string[]; observed?: PublicObserved | null }

/** 단계를 둔 채 주입만 멈춘다. 빠지는 때는 강등과 같다. 이 호출이 멈췄으면 true, 적용 중이 아니거나 이미 멈춰 있었으면 false */
export async function pausePromotion(pool: Pool, p: { id: string; by: string; reason: string } & Measured): Promise<boolean> {
    if (!(await new RsiPromotionRepository(pool).pause({ ...p, reason: p.reason.slice(0, RSI_REASON_MAX_CHARS) }))) return false;
    clearGuidanceCache();
    logger.warn(`승격 ${p.id} 일시 중지(${p.by})`);
    return true;
}

/** 멈춘 지침을 같은 단계에서 다시 적용한다. */
export async function resumePromotion(pool: Pool, p: { id: string; by: string; reason?: string }): Promise<void> {
    await assertKillSwitchReleased();
    if (!(await new RsiPromotionRepository(pool).resume(p))) throw refused('재개할 수 없습니다 — 멈춰 둔 지침을 관리자만 재개할 수 있고, 그사이 강등됐거나 만료됐을 수 있습니다');
    clearGuidanceCache();
    logger.info(`승격 ${p.id} 재개`);
}

/**
 * 적용을 그만둔다. 다음 채팅부터 빠지고, 도는 작업에서는 다음 턴에 빠진다. 이 호출이 내렸으면 true, 이미 내려가 있었으면 false.
 * ledger 는 누가 왜 내렸는가 — 관리자가 내린 것이 기본이다. mayReturn 이면 원장에 남기지 않아 같은 제안이 다시 올라올 수 있다.
 */
export async function demotePromotion(pool: Pool, p: { id: string; by: string; reason: string; ledger?: { stage: RejectionStage; reasons: readonly string[] }; mayReturn?: boolean; observed?: PublicObserved | null }): Promise<boolean> {
    const repo = new RsiPromotionRepository(pool);
    const from = stepOf(await load(repo, p.id));
    if (from.stage === 'demoted') return false;
    const { ledger = { stage: 'admin', reasons: ['demoted'] }, mayReturn = false } = p;
    if (!(await repo.demote({ id: p.id, by: p.by, reason: p.reason.slice(0, RSI_REASON_MAX_CHARS), from, ledger, mayReturn, observed: p.observed }))) {
        throw rsiConflict('changed', '강등하지 못했습니다 — 그사이 단계가 바뀌었습니다. 다시 불러온 뒤 결정하세요');
    }
    clearGuidanceCache();
    logger.info(`승격 ${p.id} 강등(${stepName(from)} 에서, ${p.by})`);
    return true;
}
