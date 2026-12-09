/**
 * 디자인 시스템(Astryx) 아티팩트 턴 판정 — 이 턴에 디자인 시스템 가이드(prompts/design-system-guide)를 싣는지.
 *
 * 사용자가 그 디자인을 말했거나(이번 메시지 또는 최근 이력), 최근 답변의 아티팩트가 이미 그 디자인 시스템을
 * import 하고 있으면(고쳐 달라는 후속 턴 — 이력의 아티팩트는 history-artifacts 가 본문으로 펼친다) 싣는다.
 * 가이드는 그 턴에만 동적 구역에 붙는다(정적 prefix 는 그대로 — 캐시 보존).
 *
 * @module config/artifact-design-system
 */

/** 디자인 시스템을 가리키는 말 — 사용자 메시지와 답변의 아티팩트 코드(`@astryxdesign/…` import) 모두에 쓴다. */
export const ARTIFACT_DESIGN_SYSTEM_PATTERNS: readonly RegExp[] = [
    /astryx/i,
    /[아애]스트릭스/,
];

/** 이번 메시지 외에 되돌아보는 최근 이력 항목 수(사용자·답변 합). 0 이면 이번 메시지만 본다. */
export const ARTIFACT_DESIGN_SYSTEM_HISTORY_LOOKBACK = ((): number => {
    const n = parseInt(process.env.ARTIFACT_DESIGN_SYSTEM_HISTORY_LOOKBACK || '6', 10);
    return Number.isFinite(n) ? Math.max(0, n) : 6;
})();
