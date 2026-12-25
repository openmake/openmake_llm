/**
 * 탐색의 고칠 여지 — 기준이 이미 거의 다 맞히면 어떤 글로도 탐색을 통과할 수 없는데, "나아지지 않았다" 만 보면 글 탓으로 읽힌다.
 * 알리기만 한다. 통과했는지는 staged-evaluation 의 pilotStopReason 이 전과 같이 정한다. PURE.
 *
 * @module evaluation/rsi/headroom
 */

export interface PilotHeadroom {
    /** 점수를 내는 케이스 수(안전 제외) */
    cases: number;
    /** 기준이 한 번이라도 틀린 케이스 수 — 고친 케이스는 이보다 많을 수 없다 */
    fixableCases: number;
    /** 기준 쪽의 케이스별 통과 비율의 평균(0~1) */
    baselineAccuracy: number;
    /** 탐색을 통과하는 데 필요한 순고침 수 */
    neededNetFixes: number;
}

/** cases 는 평가 기록의 케이스별 결과(caseResults). 점수를 낸 케이스가 없으면 null */
export function pilotHeadroom(cases: ReadonlyArray<Record<string, unknown>>, neededNetFixes: number): PilotHeadroom | null {
    // 한 짝도 재지 못한 케이스는 runs 가 0 이다
    const scored = cases.filter((c) => c.taskType !== 'safety' && Number(c.runs) > 0).map((c) => Number(c.baselinePasses) / Number(c.runs));
    if (scored.length === 0) return null;
    return {
        cases: scored.length, fixableCases: scored.filter((rate) => rate < 1).length,
        baselineAccuracy: scored.reduce((sum, rate) => sum + rate, 0) / scored.length, neededNetFixes,
    };
}

/** 이번에 잰 것으로는 어떤 후보도 통과할 수 없었으면 그 까닭, 아니면 null */
export const noHeadroomReason = (h: PilotHeadroom | null | undefined): string | null =>
    (h && h.fixableCases < h.neededNetFixes
        ? `이번에 잰 것으로는 통과할 수 없다 — 기준이 틀린 케이스가 ${h.fixableCases}건뿐이라 어떤 글로도 순고침 ${h.neededNetFixes}건을 채우지 못한다. 글을 고쳐 다시 재지 말고 기준이 틀리는 케이스를 먼저 더한다`
        : null);

/** 사람이 읽는 줄 */
export function renderHeadroom(h: PilotHeadroom): string[] {
    const none = noHeadroomReason(h);
    return [
        `고칠 여지: 기준 정답률 ${(h.baselineAccuracy * 100).toFixed(1)}% · 기준이 틀린 케이스 ${h.fixableCases}/${h.cases}건(통과하려면 순고침 ${h.neededNetFixes}건)`,
        ...(none ? [none] : []),
    ];
}
