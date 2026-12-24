/**
 * 탐색 케이스 — 제안기 쪽 코드(src/rsi)가 평가셋에서 읽을 수 있는 **유일한 통로**.
 *
 * 봉인·앵커 케이스를 지목하면 본문 없이 거절한다. 매니페스트에 없는 케이스(새로 더했으나 아직 배정하지 않은 것)도 내주지 않는다 —
 * 배정 전에 보여 주면 그 케이스는 봉인으로 쓸 수 없다.
 *
 * @module evaluation/rsi/pilot-cases
 */
import { loadCaseCatalog, type RsiEvalCase } from './case-catalog';
import { loadSplitManifest } from './split-manifest';
import { matchesFilter, type RsiCaseFilter } from './split-types';

export type { RsiEvalCase, RsiCasePayload } from './case-catalog';

export class HoldoutAccessError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'HoldoutAccessError';
    }
}

export function loadPilotCases(filter: RsiCaseFilter = {}): RsiEvalCase[] {
    const pilot = new Set(loadSplitManifest().cases.filter((c) => c.split === 'pilot').map((c) => c.key));
    return loadCaseCatalog().filter((c) => pilot.has(c.key) && matchesFilter(c, filter));
}

export function getPilotCase(key: string): RsiEvalCase {
    const found = loadPilotCases().find((c) => c.key === key);
    // 봉인인지 없는 케이스인지 구분해 알려 주지 않는다 — 키를 넣어 보며 봉인 목록을 알아낼 수 있다
    if (!found) throw new HoldoutAccessError(`탐색 분할에 없는 케이스다: ${key}`);
    return found;
}
