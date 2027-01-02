/**
 * 도구 호출을 보냈지만 결과를 알 수 없을 때의 문구 — 프롬프트 파일(인라인 금지). 모델에게 돌아가는 도구 결과 문구다.
 *
 * 글은 모두 고정이다. 도구·서버 이름과 오류 원문은 서버가 정하는 글이라 넣지 않는다(로그에만 남긴다).
 * 오류 분류기(tool-contract/tool-error-classifier)가 같은 표의 머리로 알아보고, 장애 집계에 쓸 분류도 이 표에서 읽는다.
 *
 * @module prompts/tool-outcome-notices
 */

const OUTCOMES = {
    /** 서버와의 연결이 끝났다 */
    disconnected: { category: 'execution', head: '연결이 끊겨 도구의 실행 결과를 확인하지 못했습니다' },
    /** HTTP 요청이 답을 받기 전에 끊겼다(fetch failed) */
    requestCut: { category: 'provider', head: '답을 받기 전에 네트워크가 끊겨 도구의 실행 결과를 확인하지 못했습니다' },
    /** HTTP 답을 받다가 끊겼다(terminated) */
    answerCut: { category: 'execution', head: '답을 받는 중에 네트워크가 끊겨 도구의 실행 결과를 확인하지 못했습니다' },
    /** 시간이 다 됐다 */
    timedOut: { category: 'timeout', head: '시간 안에 답이 오지 않아 도구의 실행 결과를 확인하지 못했습니다' },
} as const;

export type UnknownOutcome = keyof typeof OUTCOMES;

/** `limitMs` 는 우리가 정한 제한 시간이다 */
export function unknownOutcomeNotice(kind: UnknownOutcome, limitMs?: number): string {
    const limit = limitMs === undefined ? '' : `(제한 ${limitMs}ms)`;
    const ran = kind === 'timedOut' ? '실제로 실행됐거나 아직 실행 중일 수 있으니' : '실제로 실행됐을 수 있으니';
    return `${OUTCOMES[kind].head}${limit}. ${ran} 결과를 먼저 확인하고, 반영되지 않았을 때만 다시 호출하세요.`;
}

/** 결과를 알 수 없다는 글이면 그 사유의 분류 */
export function unknownOutcomeCategory(text: string): (typeof OUTCOMES)[UnknownOutcome]['category'] | undefined {
    return Object.values(OUTCOMES).find((o) => text.includes(o.head))?.category;
}
