/**
 * 승격한 지침의 만료·재검증 — 만료 전에 봉인 평가를 다시 통과했으면 만료일을 늘리고, 아니면 만료일에 강등한다(docs/rsi/protocol.md 5절).
 * 재평가에 실패한 것만 원장에 남긴다. 재평가를 하지 않은 것은 나빠졌다는 증거가 없으므로 같은 제안이 다시 올라올 수 있게 둔다.
 *
 * 평가를 돌리지 않는다. 평가는 저장소 체크아웃에서 사람이 돌리고, 여기서는 rsi_evaluations 에 결과가 있는지만 본다.
 * RSI_ENABLED 가 꺼져 있으면 아무것도 하지 않는다 — 만료된 지침은 그동안에도 실리지 않고(조회가 만료일을 본다), 다시 켜면 그때 정리한다.
 *
 * @module rsi/expiry
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_EXPIRY } from '../config/rsi';
import { RSI_REEVALUATION_DAYS } from '../config/rsi-gate';
import { RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import { RsiExpiryRepository, type ExpiringPromotion } from '../data/repositories/rsi-expiry-repository';
import { RsiGateRepository } from '../data/repositories/rsi-gate-repository';
import { getAuditService } from '../services/AuditService';
import { createLogger } from '../utils/logger';
import { judgeReevaluation, type Reevaluation } from './gate';
import { demotePromotion, stepName } from './promotion';

const logger = createLogger('RsiExpiry');
const DAY_MS = 86_400_000;

/** 만료 정리가 한 일의 이름 — 이력·감사 기록·지표가 같은 이름을 쓴다 */
export const EXPIRY_ACTOR = 'system:expiry';

/** PURE: 이때부터 시작한 평가만 재평가로 친다 — 승인 전의 것과, 앞서 만료일을 늘릴 때 이미 쓴 것은 빠진다 */
export function reevaluationSince(p: Pick<ExpiringPromotion, 'approved_at' | 'expires_at'>, ttlDays: number): Date {
    return new Date(Math.max(p.approved_at.getTime(), p.expires_at.getTime() - Math.min(RSI_REEVALUATION_DAYS, ttlDays) * DAY_MS));
}

async function reevaluationOf(pool: Pool, p: ExpiringPromotion): Promise<Reevaluation> {
    const gate = new RsiGateRepository(pool);
    const [candidate, registration, evidence] = await Promise.all([
        new RsiCandidateRepository(pool).getForGate(p.candidate_id), gate.getRegistration(p.candidate_id), gate.getEvidence(p.candidate_id),
    ]);
    if (!candidate) return { result: 'none', reasons: [], runIds: [] };
    return judgeReevaluation({ candidate, registration, ...evidence, since: reevaluationSince(p, getConfig().rsi.candidateTtlDays) });
}

/** 만료가 가까운 승격과, 만료일을 늘릴 재평가가 있는지 — 관리자 지표 */
export async function listExpiringPromotions(pool: Pool): Promise<Array<{ candidate_id: string; step: string; expires_at: Date; reevaluated: boolean }>> {
    const rows = await new RsiExpiryRepository(pool).listExpiring({ withinDays: RSI_REEVALUATION_DAYS, limit: RSI_EXPIRY.MAX_LISTED });
    return Promise.all(rows.map(async (p) => ({
        candidate_id: p.candidate_id, step: stepName({ stage: p.stage, canaryStage: p.canary_stage }), expires_at: p.expires_at, reevaluated: (await reevaluationOf(pool, p)).result === 'passed',
    })));
}

async function settle(pool: Pool, p: ExpiringPromotion): Promise<'renewed' | 'demoted' | null> {
    const { result, reasons, runIds } = await reevaluationOf(pool, p);
    const audit = { resourceType: 'rsi', resourceId: p.candidate_id };
    const step = stepName({ stage: p.stage, canaryStage: p.canary_stage });
    if (result === 'passed') {
        const { candidateTtlDays: ttlDays } = getConfig().rsi;
        const reason = `봉인 재평가를 통과해 만료일을 ${ttlDays}일 늘림(${runIds.join(', ')})`;
        if (!(await new RsiExpiryRepository(pool).renew({ ...p, ttlDays, by: EXPIRY_ACTOR, reason }))) return null;
        await getAuditService().logAudit({ ...audit, action: 'rsi.candidate_renewed', details: { by: EXPIRY_ACTOR, reason, step, run_ids: runIds } });
        return 'renewed';
    }
    if (!p.lapsed) return null;
    const failed = result === 'failed';
    const reason = failed ? `만료 전 봉인 재평가를 통과하지 못했습니다(${reasons.join(', ')})` : '만료 전에 봉인 재평가를 하지 않았습니다';
    const code = failed ? 'reevaluation_failed' : 'not_reevaluated';
    if (!(await demotePromotion(pool, { id: p.id, by: EXPIRY_ACTOR, reason, ledger: { stage: 'expiry', reasons: [code] }, mayReturn: !failed }))) return null;
    await getAuditService().logAudit({ ...audit, action: 'rsi.candidate_demoted', details: { by: EXPIRY_ACTOR, reason, reasons: [code], from: step, step: 'demoted', run_ids: runIds } });
    return 'demoted';
}

/** 만료일이 지났거나 곧 지날 승격을 정리한다. 하나가 실패해도 나머지는 본다. */
export async function settleExpiringPromotions(pool: Pool): Promise<{ renewed: number; demoted: number }> {
    const done = { renewed: 0, demoted: 0 };
    if (!getConfig().rsi.enabled) return done;
    for (const p of await new RsiExpiryRepository(pool).listExpiring({ withinDays: RSI_EXPIRY.RENEW_AHEAD_DAYS, limit: RSI_EXPIRY.MAX_LISTED })) {
        try {
            const what = await settle(pool, p);
            if (what) done[what]++;
        } catch (e) {
            logger.warn(`승격 ${p.id} 만료 정리 실패(다음 회차에 재시도): ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    return done;
}
