/**
 * 증거 원장의 주기 작업 — 끝난 에이전트 작업 옮기기와, 증거·루브릭 초안의 보존 정리. schedulers/index 가 타이머를 등록한다.
 *
 * RSI_ENABLED 는 재시작 없이 바뀌므로 타이머는 늘 걸고 회차마다 읽는다. 꺼져 있으면 옮기지 않고, 이미 쌓인 증거의 보존 정리만 한다.
 *
 * @module rsi/evidence-scheduler
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_EVIDENCE } from '../config/rsi';
import { RsiEvidenceRepository } from '../data/repositories/rsi-evidence-repository';
import { RsiRubricRepository } from '../data/repositories/rsi-rubric-repository';
import { createLogger } from '../utils/logger';
import { sweepAgentTaskEvidence } from './agent-task-evidence';

const logger = createLogger('RsiEvidence');

/** 한 회차를 도는 함수 — 정리는 PURGE_MS 마다 한 번만 한다. 두 일은 서로의 실패에 영향받지 않는다. */
export function createEvidenceTick(getPool: () => Pool): () => Promise<void> {
    let nextPurgeAt = 0;
    return async () => {
        try {
            const added = await sweepAgentTaskEvidence(getPool());
            if (added > 0) logger.info(`에이전트 작업 증거 ${added}건 기록`);
        } catch (e) {
            logger.warn(`에이전트 작업 증거 수집 실패(다음 회차에 재시도): ${e instanceof Error ? e.message : String(e)}`);
        }
        if (Date.now() < nextPurgeAt) return;
        nextPurgeAt = Date.now() + RSI_EVIDENCE.PURGE_MS;
        try {
            const { candidateTtlDays, evidenceRetentionDays } = getConfig().rsi;
            // 루브릭을 먼저 지운다 — 인용이 풀린 증거까지 같은 회차에 정리된다
            const rubrics = await new RsiRubricRepository(getPool()).purge(candidateTtlDays);
            const purged = await new RsiEvidenceRepository(getPool()).purge(evidenceRetentionDays);
            if (rubrics + purged > 0) logger.info(`보존 정리 — 루브릭 ${rubrics}건, 증거 ${purged}건 삭제`);
        } catch (e) {
            logger.warn(`증거·루브릭 보존 정리 실패(다음 주기에 재시도): ${e instanceof Error ? e.message : String(e)}`);
        }
    };
}
