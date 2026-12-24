/**
 * 보존 정리 — 만료된 후보, 쓰이지 않은 루브릭, 대상이 사라진 정리 제안, 보존 일수가 지난 증거를 지우고, 오래된 거부 원장을 줄인다. rsi/evidence-scheduler 가 한 시간마다 부른다.
 *
 * 근거를 낸 사용자가 모두 떠나거나 수집을 끄면 그 신호에서 나온 지침은 더 쓰지 않는다. 적용 중이던 것은 강등을 거쳐 내리고(사유 evidence_withdrawn), 승인·판정·이력은
 * 기록으로 남긴다. 누구의 신호였는지는 어디에도 적지 않는다. 지워진 관리자 계정의 id 도 그 기록에서 비운다.
 *
 * @module rsi/retention
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_SLEEP } from '../config/rsi';
import { RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import { RsiCollectionRepository } from '../data/repositories/rsi-collection-repository';
import { RsiEvidenceRepository } from '../data/repositories/rsi-evidence-repository';
import { RsiPromotionRepository } from '../data/repositories/rsi-promotion-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { RsiRubricRepository } from '../data/repositories/rsi-rubric-repository';
import { RsiSuggestionRepository } from '../data/repositories/rsi-suggestion-repository';
import { getAuditService } from '../services/AuditService';
import { createLogger } from '../utils/logger';
import { demotePromotion, stepName } from './promotion';

const logger = createLogger('RsiRetention');

/** 보존 정리가 한 일의 이름 — 감사 기록에 남는다 */
export const RETENTION_ACTOR = 'system:retention';

/** 근거가 모두 사라진 지침을 내린다. 같은 실패가 다른 사용자에게서 다시 모이면 새로 제안될 수 있다. 하나가 실패해도 나머지는 내린다 */
async function withdrawUnsupported(pool: Pool): Promise<number> {
    const reasons = ['evidence_withdrawn'];
    const reason = '근거가 된 신호가 모두 지워져 적용을 그만둡니다 — 신호를 남긴 사용자가 떠났거나 수집을 껐습니다';
    let withdrawn = 0;
    for (const p of await new RsiPromotionRepository(pool).listUnsupported()) {
        const from = stepName({ stage: p.stage, canaryStage: p.canary_stage });
        try {
            if (!(await demotePromotion(pool, { id: p.id, by: RETENTION_ACTOR, reason, ledger: { stage: 'expiry', reasons }, mayReturn: true }))) continue;
            withdrawn++;
            await getAuditService().logAudit({
                action: 'rsi.candidate_demoted', resourceType: 'rsi', resourceId: p.candidate_id, details: { by: RETENTION_ACTOR, reason, reasons, from, step: 'demoted' },
            });
        } catch (e) {
            logger.error(`근거가 사라진 승격 ${p.id}(${from}) 을 내리거나 알리지 못했습니다:`, e);
        }
    }
    return withdrawn;
}

/** 적용 중인 것을 먼저 내리고, 후보 → 루브릭 → 증거 순서로 지운다 — 앞의 것이 잡고 있던 것까지 같은 회차에 정리된다. */
export async function purgeStored(pool: Pool): Promise<void> {
    const { candidateTtlDays, rubricDraftRetentionDays, evidenceRetentionDays } = getConfig().rsi;
    const turnedOff = await new RsiCollectionRepository(pool).purgeTurnedOff();
    const withdrawn = await withdrawUnsupported(pool);
    const candidates = await new RsiCandidateRepository(pool).expire(candidateTtlDays);
    const rubrics = await new RsiRubricRepository(pool).purge(rubricDraftRetentionDays);
    const forgotten = await new RsiPromotionRepository(pool).forgetAccounts();
    const suggestions = await new RsiSuggestionRepository(pool).purge(candidateTtlDays);
    const compacted = await new RsiRejectionRepository(pool).compact(RSI_SLEEP.LEDGER_DETAIL_DAYS, RSI_SLEEP.LEDGER_BATCH);
    const evidence = turnedOff + await new RsiEvidenceRepository(pool).purge(evidenceRetentionDays);
    if (withdrawn + candidates.expired + candidates.purged + rubrics + suggestions + compacted + evidence + forgotten > 0) {
        logger.info(`보존 정리 — 근거가 사라진 지침 ${withdrawn}건 강등, 후보 ${candidates.expired}건 만료·${candidates.purged}건 삭제, 루브릭 ${rubrics}건, 정리 제안 ${suggestions}건, 증거 ${evidence}건 삭제, 거부 원장 ${compacted}건 줄임, 지워진 계정 ${forgotten}건 비움`);
    }
}
