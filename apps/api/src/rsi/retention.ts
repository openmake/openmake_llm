/**
 * 보존 정리 — 만료된 후보, 쓰이지 않은 루브릭, 대상이 사라진 정리 제안, 보존 일수가 지난 증거를 지우고, 오래된 거부 원장을 줄인다. rsi/evidence-scheduler 가 한 시간마다 부른다.
 *
 * 근거를 낸 사용자가 모두 떠나거나 수집을 끄면 그 루브릭에서 나온 지침도 지워진다. 적용 중이던 지침이 말없이 사라지지 않게 감사 기록을 남긴다.
 * 누구의 증거였는지는 적지 않는다.
 *
 * @module rsi/retention
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_SLEEP } from '../config/rsi';
import { RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import { RsiCollectionRepository } from '../data/repositories/rsi-collection-repository';
import { RsiEvidenceRepository } from '../data/repositories/rsi-evidence-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { RsiRubricRepository, type LostPromotion } from '../data/repositories/rsi-rubric-repository';
import { RsiSuggestionRepository } from '../data/repositories/rsi-suggestion-repository';
import { getAuditService } from '../services/AuditService';
import { createLogger } from '../utils/logger';
import { clearGuidanceCache } from './guidance';
import { stepName } from './promotion';

const logger = createLogger('RsiRetention');

/** 보존 정리가 한 일의 이름 — 감사 기록에 남는다 */
export const RETENTION_ACTOR = 'system:retention';

/** 이미 지워졌으므로 기록에 실패해도 되돌리지 않고 로그에 남긴다 */
async function recordLost(p: LostPromotion): Promise<void> {
    const step = stepName({ stage: p.stage, canaryStage: p.canary_stage });
    try {
        await getAuditService().logAudit({
            action: 'rsi.candidate_removed', resourceType: 'rsi', resourceId: p.candidate_id,
            details: {
                by: RETENTION_ACTOR, reason: '근거가 된 증거가 모두 지워져 지침과 승인 기록을 함께 지웠습니다', from: step, promotion: p.id,
                candidate_hash: p.candidate_hash, kind: p.kind, surface: p.surface, scope: `${p.scope_type}:${p.scope_id}`,
            },
        });
    } catch (e) {
        logger.error(`후보 ${p.candidate_id}(${step}) 이(가) 근거와 함께 지워졌으나 감사 기록을 남기지 못했습니다:`, e);
    }
}

/** 후보 → 루브릭 → 증거 순서로 지운다 — 앞의 것이 잡고 있던 것까지 같은 회차에 정리된다. */
export async function purgeStored(pool: Pool): Promise<void> {
    const { candidateTtlDays, rubricDraftRetentionDays, evidenceRetentionDays } = getConfig().rsi;
    const turnedOff = await new RsiCollectionRepository(pool).purgeTurnedOff();
    const candidates = await new RsiCandidateRepository(pool).expire(candidateTtlDays);
    const rubrics = await new RsiRubricRepository(pool).purge(rubricDraftRetentionDays);
    if (rubrics.lost.length > 0) clearGuidanceCache();
    for (const lost of rubrics.lost) await recordLost(lost);
    const suggestions = await new RsiSuggestionRepository(pool).purge(candidateTtlDays);
    const compacted = await new RsiRejectionRepository(pool).compact(RSI_SLEEP.LEDGER_DETAIL_DAYS, RSI_SLEEP.LEDGER_BATCH);
    const evidence = turnedOff + await new RsiEvidenceRepository(pool).purge(evidenceRetentionDays);
    if (candidates.expired + candidates.purged + rubrics.purged + suggestions + compacted + evidence > 0) {
        logger.info(`보존 정리 — 후보 ${candidates.expired}건 만료·${candidates.purged}건 삭제, 루브릭 ${rubrics.purged}건, 정리 제안 ${suggestions}건, 증거 ${evidence}건 삭제, 거부 원장 ${compacted}건 줄임`);
    }
}
