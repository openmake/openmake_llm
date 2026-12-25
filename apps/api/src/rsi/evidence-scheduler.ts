/**
 * 증거 원장의 주기 작업 — 끝난 에이전트 작업 옮기기와, 승격한 지침의 만료 정리, 후보 만료, 증거·루브릭 초안의 보존 정리. schedulers/index 가 타이머를 등록한다.
 *
 * RSI_ENABLED 는 재시작 없이 바뀌므로 타이머는 늘 걸고 회차마다 읽는다. 꺼져 있으면 모으지 않는다. 다만 켰다가 끈 설치에 남은 증거와,
 * 꺼진 채로도 관리자가 쓸 수 있는 후보(rsi/manual)는 보존 기간을 지켜야 하므로, 남은 것이 있는지 정리 주기(PURGE_MS)마다 한 번 확인하고 있을 때만 정리한다.
 *
 * @module rsi/evidence-scheduler
 */
import type { Pool } from 'pg';
import { getConfig } from '../config/env';
import { RSI_EVIDENCE } from '../config/rsi';
import { RsiEvidenceRepository } from '../data/repositories/rsi-evidence-repository';
import { createLogger } from '../utils/logger';
import { sweepAgentTaskEvidence } from './agent-task-evidence';
import { noteCollectionOff } from './collecting-since';
import { settleExpiringPromotions } from './expiry';
import { purgeStored } from './retention';

const logger = createLogger('RsiEvidence');

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 한 회차를 도는 함수 — 정리는 PURGE_MS 마다 한 번만 한다. 어느 일도 다른 일의 실패에 영향받지 않고, 정리하다 실패한 것이 있으면 다음 회차에 다시 한다. */
export function createEvidenceTick(getPool: () => Pool): () => Promise<void> {
    let nextPurgeAt = 0;
    let nextWithdrawAt = 0;
    /** 꺼져 있고 지울 것도 없었다 — 다시 켜지거나 다음 정리 주기가 될 때까지 아무것도 하지 않는다. 그 사이 다른 프로세스가 후보를 넣을 수 있어 영영 쉬지는 않는다 */
    let idle = false;

    /** 하나라도 실패했으면 false */
    const settle = async (): Promise<boolean> => {
        try {
            const { renewed, demoted } = await settleExpiringPromotions(getPool());
            if (renewed + demoted > 0) logger.info(`만료 정리 — 지침 ${renewed}건 연장, ${demoted}건 강등`);
            return true;
        } catch (e) {
            logger.warn(`만료 정리 실패(다음 회차에 재시도): ${messageOf(e)}`);
            return false;
        }
    };
    const purge = async (enabled: boolean, now: number): Promise<boolean> => {
        try {
            if (!enabled && !(await new RsiEvidenceRepository(getPool()).hasStored())) { idle = true; return true; }
            const withdraw = now >= nextWithdrawAt;
            const done = (await purgeStored(getPool(), { withdraw })).length === 0;
            if (withdraw && done) nextWithdrawAt = now + RSI_EVIDENCE.WITHDRAW_MS;
            return done;
        } catch (e) {
            logger.warn(`증거·루브릭 보존 정리 실패(다음 회차에 재시도): ${messageOf(e)}`);
            return false;
        }
    };

    return async () => {
        const { enabled } = getConfig().rsi;
        if (enabled) idle = false;
        else {
            noteCollectionOff();
            if (idle && Date.now() < nextPurgeAt) return;
        }
        try {
            const added = await sweepAgentTaskEvidence(getPool());
            if (added > 0) logger.info(`에이전트 작업 증거 ${added}건 기록`);
        } catch (e) {
            logger.warn(`에이전트 작업 증거 수집 실패(다음 회차에 재시도): ${messageOf(e)}`);
        }
        const now = Date.now();
        if (now < nextPurgeAt) return;
        const settled = await settle();
        if ((await purge(enabled, now)) && settled) nextPurgeAt = now + RSI_EVIDENCE.PURGE_MS;
    };
}
