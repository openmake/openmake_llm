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
import { RsiManualRepository } from '../data/repositories/rsi-manual-repository';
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

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 근거가 모두 사라진 지침을 내린다. 같은 실패가 다른 사용자에게서 다시 모이면 새로 제안될 수 있다. 하나가 실패해도 나머지는 내리고, 다 본 뒤에 던진다 */
async function withdrawUnsupported(pool: Pool): Promise<number> {
    const reasons = ['evidence_withdrawn'];
    const reason = '근거가 된 신호가 모두 지워져 적용을 그만둡니다 — 신호를 남긴 사용자가 떠났거나 수집을 껐습니다';
    let withdrawn = 0;
    let failed = 0;
    for (const p of await new RsiPromotionRepository(pool).listUnsupported()) {
        const from = stepName({ stage: p.stage, canaryStage: p.canary_stage });
        let demoted = false;
        try {
            demoted = await demotePromotion(pool, { id: p.id, by: RETENTION_ACTOR, reason, ledger: { stage: 'expiry', reasons }, mayReturn: true });
            if (!demoted) continue;
            withdrawn++;
            await getAuditService().logAudit({
                action: 'rsi.candidate_demoted', resourceType: 'rsi', resourceId: p.candidate_id, details: { by: RETENTION_ACTOR, reason, reasons, from, step: 'demoted' },
            });
        } catch (e) {
            // 내린 뒤 감사 기록만 실패한 것은 다시 불러도 할 일이 없다
            if (!demoted) failed++;
            logger.error(`근거가 사라진 승격 ${p.id}(${from}) 을 내리거나 알리지 못했습니다:`, e);
        }
    }
    if (failed > 0) throw new Error(`${failed}건을 내리지 못했습니다`);
    return withdrawn;
}

/**
 * 적용 중인 것을 먼저 내리고, 후보 → 증거 → 루브릭 순서로 지운다 — 근거가 사라진 루브릭과 그 후보까지 같은 회차에 정리된다.
 * 단계 하나가 실패해도 나머지는 한다 — 한 곳의 장애가 보존 기간을 어기게 하지 않는다. 실패한 단계의 이름을 돌려주니 부르는 쪽이 곧 다시 부른다.
 * withdraw 를 끄면 근거를 잃은 지침을 내리는 기록은 다음으로 미룬다. 그 지침은 이미 실리지 않는다(listApplicable).
 */
export async function purgeStored(pool: Pool, { withdraw = true }: { withdraw?: boolean } = {}): Promise<string[]> {
    const { candidateTtlDays, rubricDraftRetentionDays, evidenceRetentionDays } = getConfig().rsi;
    const failed: string[] = [];
    const counts: string[] = [];
    const step = async (name: string, run: () => Promise<number>): Promise<void> => {
        try {
            const n = await run();
            if (n > 0) counts.push(`${name} ${n}건`);
        } catch (e) {
            failed.push(name);
            logger.warn(`보존 정리의 "${name}" 단계 실패(다음 회차에 재시도): ${messageOf(e)}`);
        }
    };
    await step('수집을 끈 사용자의 신호 삭제', () => new RsiCollectionRepository(pool).purgeTurnedOff());
    await step('학습 기록 삭제', () => new RsiCollectionRepository(pool).purgeLearned(evidenceRetentionDays));
    if (withdraw) await step('근거가 사라진 지침 강등', () => withdrawUnsupported(pool));
    await step('후보 만료·삭제', async () => { const { expired, purged } = await new RsiCandidateRepository(pool).expire(candidateTtlDays); return expired + purged; });
    await step('증거 삭제', () => new RsiEvidenceRepository(pool).purge(evidenceRetentionDays));
    await step('루브릭 삭제', () => new RsiRubricRepository(pool).purge(rubricDraftRetentionDays));
    await step('직접 쓴 후보의 비평 기록 삭제', () => new RsiManualRepository(pool).purge());
    await step('지워진 계정 비움', () => new RsiPromotionRepository(pool).forgetAccounts());
    await step('정리 제안 삭제', () => new RsiSuggestionRepository(pool).purge(candidateTtlDays));
    await step('거부 원장 줄임', () => new RsiRejectionRepository(pool).compact(RSI_SLEEP.LEDGER_DETAIL_DAYS, RSI_SLEEP.LEDGER_BATCH));
    if (counts.length > 0) logger.info(`보존 정리 — ${counts.join(', ')}`);
    return failed;
}
