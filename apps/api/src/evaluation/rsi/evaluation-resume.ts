/**
 * 끊긴 평가를 이어 돌리기 — 도는 동안 잰 데까지를 평가 기록에 적어 두고, 같은 계획·모델·실행 조건이면 남은 짝만 잰다.
 *
 * 봉인은 한 번 열면 닳는다. 재시작이나 네트워크 끊김으로 처음부터 다시 재면 그때까지의 토큰과 봉인 한 번을 함께 버린다. 이어 돌린 실행은 새로 여는 것이
 * 아니라 같은 실행이므로 봉인을 연 횟수도 늘지 않는다. 다만 결과를 모른 채 버린 짝과 이어 돌린 횟수는 적는다 — 많으면 게이트가 보류한다.
 *
 * @module evaluation/rsi/evaluation-resume
 */
import { createHash } from 'crypto';
import { RSI_GATE } from '../../config/rsi-gate';
import { FRESH_RUN_STATE, type RsiEvaluationProgress, type RsiEvaluationRepository, type RsiEvaluationRow, type RsiRunConditions, type RsiRunLock, type RsiRunState } from '../../data/repositories/rsi-evaluation-repository';
import type { RsiEvalCase } from './case-catalog';
import { planHash, type EvaluationPlan, type PlannedModel } from './evaluation-plan';
import { caseKeyOf, EvaluationPausedError, type CaseOutcome, type PairedProgress } from './paired-runner';
import { changedConditions, sealedConditionsRefusal } from './run-conditions';
import { RSI_STATUS_REASON_MAX_CHARS } from './settings';
import { expectedPairTokens } from './stage-cost';

const OWNER_CHARS = 16;

/**
 * PURE: 후보 하나를 재는 실행의 이름 — 잠금과, 그 실행이 만든 에이전트 작업의 표식에 쓴다. 예산을 후보 단위로 세므로 모델이 달라도 같은 이름이다 —
 * 탐색과 봉인, 모델군의 두 모델이 함께 돌면 서로 쓴 것을 모른 채 상한을 넘긴다.
 */
export function runOwner(plan: Pick<EvaluationPlan, 'candidateHash'>): string {
    return createHash('sha256').update(plan.candidateHash).digest('hex').slice(0, OWNER_CHARS);
}

export interface LockingStore { tryLock(key: string): Promise<RsiRunLock | null> }

/** 잠금을 쥔 동안만 돌린다 */
export async function withRunLock<T>(deps: { store: LockingStore }, owner: string, run: (lock: RsiRunLock) => Promise<T>): Promise<T> {
    const lock = await deps.store.tryLock(owner);
    if (!lock) throw new Error('같은 후보를 재는 실행이 이미 돌고 있다 — 그것이 끝나거나 멈춘 뒤에 다시 한다');
    try {
        return await run(lock);
    } finally {
        await lock.release();
    }
}

/** PURE: 끊긴 평가를 지금 조건으로 이을 수 있나 — 없으면 이유 */
export function resumeRefusal(row: RsiEvaluationRow, plan: EvaluationPlan, model: PlannedModel, now: RsiRunConditions): string | null {
    if (row.protocolHash !== planHash(plan)) return `시작할 때와 계획이 다르다(시작 ${row.protocolHash}, 지금 ${planHash(plan)})`;
    if (row.modelId !== model.id || row.modelVersion !== model.version) return `시작할 때와 모델이 다르다(시작 ${row.modelId} ${row.modelVersion}, 지금 ${model.id} ${model.version})`;
    return changedConditions(row.conditions, now);
}

/** PURE: 이 기록이 게이트의 상한을 넘었나 — 넘으면 승격 게이트가 보류한다 */
export const interruptedTooOften = (run: Pick<RsiRunState, 'resumes' | 'discarded'>): boolean =>
    run.resumes > RSI_GATE.MAX_RESUMES || run.discarded.length > RSI_GATE.MAX_DISCARDED_PAIRS;

/** PURE: 끊긴 기록을 잇는 실행의 상태와, 버려진 짝에 썼을 토큰의 어림 */
export function resumedRun(row: Pick<RsiEvaluationRow, 'run' | 'caseResults'>, cases: readonly RsiEvalCase[]): { run: RsiRunState; lostTokens: number } {
    const before = row.run ?? FRESH_RUN_STATE;
    const { inFlight } = before;
    const lost = inFlight === null ? undefined : cases.find((c) => c.key === caseKeyOf(inFlight));
    return {
        run: { ...before, resumes: before.resumes + 1, discarded: inFlight === null ? before.discarded : [...before.discarded, inFlight], inFlight: null },
        // 강제로 끝난 짝이 얼마를 썼는지는 아무도 모른다 — 안 쓴 것으로 치면 끊을수록 예산이 는다
        lostTokens: inFlight === null ? 0 : Math.max(0, ...(lost ? [lost] : cases).map((c) => expectedPairTokens(c, row.caseResults))),
    };
}

/** 처음 읽은 실행 조건과, 지금 다시 읽는 길 */
export interface WatchedConditions { conditions: RsiRunConditions; rereadConditions: () => Promise<RsiRunConditions> }

/** 봉인·앵커를 여는 순간의 조건 — 처음 읽은 뒤에 바꾼 것이 있으면 기록에 적힌 조건으로 재는 것이 아니다 */
export async function openingRefusal({ conditions, rereadConditions }: WatchedConditions): Promise<string | null> {
    return sealedConditionsRefusal(conditions) ?? changedConditions(conditions, await rereadConditions());
}

/** 다 재고 난 뒤의 조건 — 바뀌었으면 이유. 읽지 못한 것은 바뀐 것이 아니므로 멈춰 두고 다음에 다시 본다(잰 짝은 기록에 있다) */
export async function driftSinceStart({ conditions, rereadConditions }: WatchedConditions): Promise<string | null> {
    const now = await rereadConditions();
    if (now.commit === null) throw new EvaluationPausedError('다 쟀지만 커밋을 읽지 못해(git) 조건이 그대로인지 확인하지 못했다');
    const changed = changedConditions(conditions, now);
    return changed && `재는 동안 실행 조건이 바뀌었다 — ${changed}`;
}

/** 잇지 않기로 한 끊긴 기록을 끝난 것으로 닫는다 — running 으로 남기면 영영 도는 것으로 보이고, 모델군의 다른 모델에게 예산을 다 쓴 것으로 세진다 */
export async function closeUnfinished(store: Pick<RsiEvaluationRepository, 'finish'>, row: RsiEvaluationRow, reason: string, cases: readonly RsiEvalCase[]): Promise<void> {
    const runs = row.caseResults.map((c) => Number(c.runs));
    await store.finish(row.runId, row.split, {
        status: 'invalid', statusReason: reason.slice(0, RSI_STATUS_REASON_MAX_CHARS), plannedCases: cases.length, comparedCases: runs.filter((n) => n > 0).length,
        excludedPairs: row.caseResults.reduce((n, c) => n + String(c.pairs ?? '').length, 0) - runs.reduce((n, r) => n + r, 0),
        spentTokens: row.spentTokens + resumedRun(row, cases).lostTokens, metrics: null, caseResults: row.caseResults,
    });
}

export function resumeNotice(row: Pick<RsiEvaluationRow, 'split' | 'runId' | 'spentTokens' | 'run' | 'caseResults'>): string {
    const { run } = resumedRun(row, []);
    const history = `이어 돌리기 ${run.resumes}번째, 도중에 버려진 짝 ${run.discarded.length}개`;
    return `끊긴 ${row.split} 평가(실행 ${row.runId}, ${row.spentTokens.toLocaleString('en-US')}토큰을 쓴 데까지)를 이어 돌린다 — 이미 잰 짝은 다시 재지 않는다. ${history}`
        + (row.split !== 'pilot' && interruptedTooOften(run) ? `. 상한(${RSI_GATE.MAX_RESUMES}번·${RSI_GATE.MAX_DISCARDED_PAIRS}개)을 넘어 승격 게이트가 보류한다` : '');
}

/** 평가 기록에 적힌 잰 데까지 → 실행기가 이어받는 모양 */
export function savedProgress(row: Pick<RsiEvaluationRow, 'caseResults' | 'spentTokens'>, run: RsiRunState, lostTokens: number): PairedProgress {
    return {
        spentTokens: row.spentTokens + lostTokens, cases: row.caseResults.map((c) => ({ ...c }) as unknown as CaseOutcome),
        inFlight: null, discarded: run.discarded, outages: run.outages,
    };
}

/** PURE: 실행기의 집계 → 평가 기록에 적는 모양. 판정에 쓰는 수치는 끝난 뒤에만 적는다 */
export function toProgressRow(p: PairedProgress, plannedCases: number, resumes: number): RsiEvaluationProgress {
    return {
        plannedCases, comparedCases: p.cases.filter((c) => c.runs > 0).length, excludedPairs: p.cases.reduce((n, c) => n + c.pairs.length - c.runs, 0),
        spentTokens: p.spentTokens, caseResults: p.cases.map((c) => ({ ...c })),
        run: { resumes, discarded: p.discarded, inFlight: p.inFlight, outages: p.outages },
    };
}
