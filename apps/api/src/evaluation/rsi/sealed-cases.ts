/**
 * 봉인·앵커 케이스 열기 — 노출 원장에 먼저 적고, 적힌 뒤에만 본문을 돌려준다(적지 못하면 열지 않는다).
 *
 * 노출은 두 가지다.
 *  · evaluation — 평가 실행기가 돌리려고 읽었다. 밖으로 나가는 것은 통과·실패 집계뿐이라 케이스는 봉인으로 남는다.
 *  · disclosure — 사람이나 다른 코드가 본문을 봤다. 그 케이스는 다음 분할에서 탐색으로 내린다(run-rsi-split --from-ledger).
 * 평가 실행기가 아닌 쪽이 evaluation 으로 적고 읽는 것은 거절한다 — 봤는데 안 본 것으로 남는다.
 *
 * @module evaluation/rsi/sealed-cases
 */
import type { HoldoutExposure } from '../../data/repositories/rsi-holdout-ledger-repository';
import { loadCaseCatalog, type RsiEvalCase } from './case-catalog';
import { HoldoutAccessError } from './pilot-cases';
import { diffSplitManifest, loadSplitManifest } from './split-manifest';
import { matchesFilter, type HoldoutSplit, type RsiCaseFilter } from './split-types';

/** 본문을 밖으로 내보내지 않는 읽는 쪽 — 지금은 쌍 평가 실행기뿐이다 */
export const HOLDOUT_EVALUATOR = 'eval:rsi';

export interface HoldoutAccess {
    /** 누가 — 역할·프로그램 이름. 사용자 이름·이메일을 적지 않는다 */
    exposedTo: string;
    /** 무슨 목적으로 */
    purpose: string;
    exposure: 'evaluation' | 'disclosure';
    candidateId?: string;
    runId?: string;
}

/** 원장에 적는 일만 필요하다 — 시험은 대역을 준다 */
export interface HoldoutLedgerWriter { record(entries: readonly HoldoutExposure[]): Promise<void> }

/** 지금 열면 막힐 케이스의 이름 — 봉인한 뒤 내용이 바뀌었거나 사라졌다. 본문은 돌려주지 않으므로 원장에 적지 않는다 */
export function driftedHoldoutCases(): string[] {
    const manifest = loadSplitManifest();
    const drift = diffSplitManifest({ ...manifest, cases: manifest.cases.filter((c) => c.split !== 'pilot') }, loadCaseCatalog());
    return [...drift.changed, ...drift.missing];
}

export async function openHoldoutCases(split: HoldoutSplit, access: HoldoutAccess, ledger: HoldoutLedgerWriter, filter: RsiCaseFilter = {}): Promise<RsiEvalCase[]> {
    if (!access.exposedTo.trim() || !access.purpose.trim()) throw new HoldoutAccessError('봉인 케이스를 열려면 누가·무슨 목적으로 여는지 적어야 한다');
    if (access.exposure === 'evaluation' && access.exposedTo !== HOLDOUT_EVALUATOR) {
        throw new HoldoutAccessError(`평가 노출은 ${HOLDOUT_EVALUATOR} 만 적을 수 있다: ${access.exposedTo}`);
    }
    const manifest = loadSplitManifest();
    const catalog = loadCaseCatalog();
    const assigned = manifest.cases.filter((c) => c.split === split);
    // 봉인한 뒤 내용이 바뀌었거나 사라진 케이스가 있으면 등록한 평가와 다른 평가다 — 조용히 빼고 진행하지 않는다
    const drift = diffSplitManifest({ ...manifest, cases: assigned }, catalog);
    const broken = [...drift.changed, ...drift.missing];
    if (broken.length) throw new HoldoutAccessError(`${split} 케이스가 분할 매니페스트와 다르다(eval:rsi:split 로 확인): ${broken.join(', ')}`);

    const keys = new Set(assigned.map((c) => c.key));
    const cases = catalog.filter((c) => keys.has(c.key) && matchesFilter(c, filter));
    if (cases.length) {
        await ledger.record(cases.map((c) => ({
            split, caseId: c.key, caseHash: c.hash, exposedTo: access.exposedTo, exposure: access.exposure, purpose: access.purpose,
            candidateId: access.candidateId ?? null, runId: access.runId ?? null,
        })));
    }
    return cases;
}
