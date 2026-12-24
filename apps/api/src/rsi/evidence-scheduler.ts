/**
 * 증거 원장의 주기 작업 — 끝난 에이전트 작업 옮기기와, 승격한 지침의 만료 정리, 후보 만료, 증거·루브릭 초안의 보존 정리. schedulers/index 가 타이머를 등록한다.
 *
 * RSI_ENABLED 는 재시작 없이 바뀌므로 타이머는 늘 걸고 회차마다 읽는다. 꺼져 있으면 DB 를 건드리지 않는다. 다만 켰다가 끈 설치에
 * 남은 증거는 보존 기간을 지켜야 하므로, 꺼진 채 뜬 프로세스는 남은 것이 있는지 한 번만 확인하고 있을 때만 정리한다.
 *
 * @module rsi/evidence-scheduler
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_EVIDENCE } from '../config/rsi';
import { RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import { RsiEvidenceRepository } from '../data/repositories/rsi-evidence-repository';
import { RsiRubricRepository } from '../data/repositories/rsi-rubric-repository';
import { createLogger } from '../utils/logger';
import { sweepAgentTaskEvidence } from './agent-task-evidence';
import { settleExpiringPromotions } from './expiry';

const logger = createLogger('RsiEvidence');

/** 한 회차를 도는 함수 — 정리는 PURGE_MS 마다 한 번만 한다. 두 일은 서로의 실패에 영향받지 않는다. */
export function createEvidenceTick(getPool: () => Pool): () => Promise<void> {
    let nextPurgeAt = 0;
    /** 꺼져 있고 지울 것도 없다 — 다시 켜질 때까지 아무것도 하지 않는다 */
    let idle = false;
    return async () => {
        const { enabled, candidateTtlDays, rubricDraftRetentionDays, evidenceRetentionDays } = getConfig().rsi;
        if (enabled) idle = false;
        else if (idle) return;
        try {
            const added = await sweepAgentTaskEvidence(getPool());
            if (added > 0) logger.info(`에이전트 작업 증거 ${added}건 기록`);
        } catch (e) {
            logger.warn(`에이전트 작업 증거 수집 실패(다음 회차에 재시도): ${e instanceof Error ? e.message : String(e)}`);
        }
        if (Date.now() < nextPurgeAt) return;
        nextPurgeAt = Date.now() + RSI_EVIDENCE.PURGE_MS;
        try {
            const { renewed, demoted } = await settleExpiringPromotions(getPool());
            if (renewed + demoted > 0) logger.info(`만료 정리 — 지침 ${renewed}건 연장, ${demoted}건 강등`);
        } catch (e) {
            logger.warn(`만료 정리 실패(다음 주기에 재시도): ${e instanceof Error ? e.message : String(e)}`);
        }
        try {
            const evidence = new RsiEvidenceRepository(getPool());
            if (!enabled && !(await evidence.hasStored())) { idle = true; return; }
            // 후보 → 루브릭 → 증거 순서로 지운다 — 앞의 것이 잡고 있던 것까지 같은 회차에 정리된다
            const candidates = await new RsiCandidateRepository(getPool()).expire(candidateTtlDays);
            const rubrics = await new RsiRubricRepository(getPool()).purge(rubricDraftRetentionDays);
            const purged = await evidence.purge(evidenceRetentionDays);
            if (candidates.expired + candidates.purged + rubrics + purged > 0) {
                logger.info(`보존 정리 — 후보 ${candidates.expired}건 만료·${candidates.purged}건 삭제, 루브릭 ${rubrics}건, 증거 ${purged}건 삭제`);
            }
        } catch (e) {
            logger.warn(`증거·루브릭 보존 정리 실패(다음 주기에 재시도): ${e instanceof Error ? e.message : String(e)}`);
        }
    };
}
