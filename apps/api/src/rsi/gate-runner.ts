/**
 * 승격 게이트를 돌리고 판정을 남긴다 — 후보·등록본·평가·노출 원장을 모아 순수 함수(rsi/gate)에 넘기고, 결과를 rsi_gate_reports 에 적는다.
 *
 *   · pass·review → 후보를 `gated`(관리자 승인 대기)로 옮긴다. 승인은 다른 길이고 여기서는 하지 못한다
 *   · reject      → 후보를 `rejected` 로 옮기고 거부 원장에 남긴다
 *   · hold        → 후보를 그대로 둔다
 *
 * 관리자가 직접 쓴 후보를 아직 비평하지 않았으면 먼저 비평한다. 비평할 수 없으면 보류하고(not_critiqued), 비평에서 물렸으면 물린다.
 *
 * 평가를 돌리지는 않는다. 평가 실행기(evaluation/rsi)가 남긴 기록과 노출 원장을 읽기만 하고, 없으면 보류한다.
 *
 * @module rsi/gate-runner
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { RSI_CRITIC } from '../config/rsi';
import { RsiCandidateRepository } from '../data/repositories/rsi-candidate-repository';
import { RsiGateRepository } from '../data/repositories/rsi-gate-repository';
import { RsiRejectionRepository } from '../data/repositories/rsi-rejection-repository';
import { RsiSuggestionRepository } from '../data/repositories/rsi-suggestion-repository';
import { BOUNDARY_LABEL } from '../prompts/rsi-proposal';
import { AppError } from '../utils/error-handler';
import { rsiConflict } from './conflict';
import { createLogger } from '../utils/logger';
import { JUDGEABLE_STATUSES, type CritiqueResult } from './candidate-types';
import { staticFindings } from './critic';
import { evaluateGate, type GateReport } from './gate';
import { critiqueCandidate, type CritiqueDeps } from './manual-critique';

const logger = createLogger('RsiGate');

const RING0_MANIFEST = resolve(__dirname, '../../../../docs/rsi/ring0-manifest.json');

/** 지금 저장소의 Ring 0 해시 — 읽지 못하면 null 이고, 게이트는 통과시키지 않는다 */
export async function readRing0Hash(file: string = RING0_MANIFEST): Promise<string | null> {
    try {
        const { ring0Hash } = JSON.parse(await readFile(file, 'utf8')) as { ring0Hash?: unknown };
        return typeof ring0Hash === 'string' && ring0Hash !== '' ? ring0Hash : null;
    } catch (e) {
        logger.warn(`Ring 0 매니페스트를 읽지 못했습니다(판정을 보류합니다): ${e instanceof Error ? e.message : String(e)}`);
        return null;
    }
}

/** 비평할 수 없었으면 null(보류). 다른 요청이 이 후보를 비평하고 있으면 보류를 남기지 않고 409 — 곧 결과가 나온다 */
async function critiqueFirst(pool: Pool, candidateId: string, p: { by: string } & CritiqueDeps): Promise<CritiqueResult | null> {
    const { critique, missing } = await critiqueCandidate(pool, candidateId, p);
    if (missing === 'running') throw rsiConflict('critique_running', '이 후보를 지금 비평하고 있습니다. 끝난 뒤 다시 판정하세요');
    return critique;
}

/** 후보 하나를 판정하고 남긴다. 이미 결정된 후보는 다시 판정하지 않는다(409). */
export async function judgeCandidate(pool: Pool, candidateId: string, p: { /** 판정을 시킨 관리자 — 비평을 돌리면 그 사람의 하루 몫에서 센다 */ by: string } & CritiqueDeps): Promise<GateReport> {
    const candidates = new RsiCandidateRepository(pool);
    const gate = new RsiGateRepository(pool);
    const candidate = await candidates.getForGate(candidateId);
    if (!candidate) throw new AppError('후보를 찾을 수 없습니다', 404);
    if (!(JUDGEABLE_STATUSES as readonly string[]).includes(candidate.status)) throw rsiConflict('already_decided', `이미 결정된 후보입니다(${candidate.status})`);
    const manual = candidate.manual && { critique: candidate.manual.critique ?? await critiqueFirst(pool, candidate.id, p) };

    const { surface, scopeType, scopeId } = candidate;
    const [nearby, merged] = await Promise.all([
        candidates.listNearby({ surface, scopeType, scopeId, limit: RSI_CRITIC.MAX_NEARBY }), new RsiSuggestionRepository(pool).mergedFrom(candidate.id),
    ]);
    // 여러 지침을 합친 후보는 원본과 겹칠 수밖에 없고, 적용되면 원본이 빠진다(rsi/guidance)
    const own = [candidate.id, ...merged].map((id) => `candidate:${id}`);
    const others = nearby.filter((n) => n.in_force && !own.includes(n.ref));
    const [registration, evidence, ring0Hash] = await Promise.all([gate.getRegistration(candidate.id), gate.getEvidence(candidate.id), readRing0Hash()]);
    const report = evaluateGate({
        candidate: {
            ...candidate, manual,
            hasBoundary: candidate.content.split('\n').at(-1)?.startsWith(`${BOUNDARY_LABEL} `) ?? false,
            overlaps: staticFindings(candidate, others).matched,
        },
        registration, ...evidence, ring0Hash,
    });

    const failed = report.conditions.filter((c) => c.result === 'fail');
    // 직접 쓴 글은 재어 본 결과로 물렸을 때만 원장에 적는다 — 비평이나 형식으로만 물린 글이 사이클이 낼 같은 글을 막지 않게
    if (report.verdict === 'reject' && (!manual || failed.some((c) => c.id !== 'form'))) {
        // 원장을 먼저 적는다 — 뒤 단계가 실패하면 다시 판정하면 되고, 원장은 같은 해시를 두 번 적지 않는다
        await new RsiRejectionRepository(pool).record({
            ...candidate, kind: candidate.kind, stage: 'gate', reasons: failed.flatMap((c) => c.reasons.map((r) => `${c.id}:${r}`)),
            snapshot: { version: report.version, numbers: report.numbers, breaks: report.breaks },
        });
    }
    const recorded = await gate.record({ candidateId: candidate.id, report, ring0Hash });
    if (!recorded) throw rsiConflict('changed', '판정하는 사이에 후보의 상태가 바뀌었습니다');
    logger.info(`후보 ${candidate.id} 판정: ${report.verdict} — ${report.conditions.filter((c) => c.result !== 'pass').map((c) => `${c.id}(${c.reasons.join(',')})`).join(' ') || '모든 조건 통과'}`);
    return report;
}
