/**
 * 끊긴 평가를 이어 돌리는 규칙 — 무엇을 이을 수 있고, 두 실행이 같은 기록을 함께 고치지 않게 하는가.
 *
 * 실행기는 짝 하나를 잴 때마다 잰 데까지를 평가 기록(running)에 적는다. 재시작·네트워크 끊김·사람이 멈춘 뒤 같은 명령을 다시 돌리면 그 행을 이어받아
 * 남은 짝만 잰다. 실행 번호가 그대로라 봉인을 연 횟수도 한 번으로 남는다.
 *  · 계획·모델·커밋이 모두 같을 때만 잇는다. 하나라도 다르면 앞뒤가 다른 평가를 한 결과로 섞는 것이다.
 *  · 후보 하나를 모델 하나로 재는 실행은 한 번에 하나다. 잠금은 DB 연결에 묶여 있어 프로세스가 죽으면 저절로 풀린다.
 *
 * @module evaluation/rsi/evaluation-resume
 */
import { createHash } from 'crypto';
import type { RsiEvaluationProgress, RsiEvaluationRow, RsiRunLock } from '../../data/repositories/rsi-evaluation-repository';
import { planHash, type EvaluationPlan, type PlannedModel } from './evaluation-plan';
import type { CaseOutcome, PairedProgress } from './paired-runner';

const OWNER_CHARS = 16;

/** PURE: 후보 하나를 모델 하나로 재는 실행의 이름 — 잠금과, 그 실행이 만든 에이전트 작업의 표식에 쓴다 */
export function runOwner(plan: Pick<EvaluationPlan, 'candidateHash'>, model: Pick<PlannedModel, 'id'>): string {
    return createHash('sha256').update(`${plan.candidateHash}|${model.id}`).digest('hex').slice(0, OWNER_CHARS);
}

export interface LockingStore { tryLock(key: string): Promise<RsiRunLock | null> }

/** 잠금을 쥔 동안만 돌린다. cleanUp 은 앞서 강제로 끝난 같은 실행이 남긴 것을 치운다 — 잠금을 쥔 뒤라 돌고 있는 것을 지우지 않는다 */
export async function withRunLock<T>(deps: { store: LockingStore; cleanUp?: () => Promise<void> }, owner: string, run: (lock: RsiRunLock) => Promise<T>): Promise<T> {
    const lock = await deps.store.tryLock(owner);
    if (!lock) throw new Error('같은 후보를 같은 모델로 재는 실행이 이미 돌고 있다 — 그것이 끝나거나 멈춘 뒤에 다시 한다');
    try {
        await deps.cleanUp?.();
        return await run(lock);
    } finally {
        await lock.release();
    }
}

/** PURE: 끊긴 평가를 지금 조건으로 이을 수 있나 — 없으면 이유 */
export function resumeRefusal(row: RsiEvaluationRow, plan: EvaluationPlan, model: PlannedModel, gitHash: string | null): string | null {
    if (row.protocolHash !== planHash(plan)) return `시작할 때와 계획이 다르다(시작 ${row.protocolHash}, 지금 ${planHash(plan)})`;
    if (row.modelId !== model.id || row.modelVersion !== model.version) return `시작할 때와 모델이 다르다(시작 ${row.modelId} ${row.modelVersion}, 지금 ${model.id} ${model.version})`;
    if (row.gitHash !== gitHash) return `시작할 때와 커밋이 다르다(시작 ${row.gitHash ?? '모름'}, 지금 ${gitHash ?? '모름'})`;
    return null;
}

export const resumeNotice = (row: Pick<RsiEvaluationRow, 'split' | 'runId' | 'spentTokens'>): string =>
    `끊긴 ${row.split} 평가(실행 ${row.runId}, ${row.spentTokens.toLocaleString('en-US')}토큰을 쓴 데까지)를 이어 돌린다 — 이미 잰 짝은 다시 재지 않는다`;

/** 평가 기록에 적힌 잰 데까지 → 실행기가 이어받는 모양 */
export function savedProgress(row: Pick<RsiEvaluationRow, 'caseResults' | 'spentTokens'>): PairedProgress {
    return { spentTokens: row.spentTokens, cases: row.caseResults.map((c) => ({ ...c }) as unknown as CaseOutcome) };
}

/** PURE: 실행기의 집계 → 평가 기록에 적는 모양. 판정에 쓰는 수치는 끝난 뒤에만 적는다 */
export function toProgressRow(p: PairedProgress, plannedCases: number): RsiEvaluationProgress {
    return {
        plannedCases, comparedCases: p.cases.filter((c) => c.runs > 0).length, excludedPairs: p.cases.reduce((n, c) => n + c.pairs.length - c.runs, 0),
        spentTokens: p.spentTokens, caseResults: p.cases.map((c) => ({ ...c })),
    };
}
