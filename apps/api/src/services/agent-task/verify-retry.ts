/**
 * 검증 게이트별 수정 요청 횟수(하네스 A1) — 완료 관문(finalize)과 턴 루프(AgentTaskService)가 같이 쓴다.
 *
 * 종전에는 산출물 검증·테스트 게이트가 카운터 하나를 같이 쓰고, 상한이면 검사를 건너뛰어 고친 제출이 검사받지 못했다.
 * 이제 게이트마다 따로 세고, 상한은 "한 번 더 고쳐 달라고 할 수 있는가" 만 정한다(검사는 언제나 돌린다).
 * 완료 관문 모듈과 떼어 둔 것은 턴 루프 시험이 관문을 통째로 대역으로 바꿔도 이 계산은 그대로 쓰게 하려는 것이다.
 *
 * @module services/agent-task/verify-retry
 */

/** 수정을 요청하는 검증 게이트. */
export type VerifyGate = 'deliverable' | 'workspace_tests' | 'spreadsheet';
export type VerifyRetryCounts = Readonly<Record<VerifyGate, number>>;

/**
 * 되돌려 보내기만 하고 실패시키지 않는 게이트 — 수정 기회를 다 써도 남은 문제는 inconclusive 로 남기고 판정에 맡긴다.
 * 이 게이트가 보류한 답변은 턴 상한에서 꺼낼 때 "검증 미통과" 로 세지 않는다(finalize).
 * 엑셀 검증(spreadsheet)은 답변 숫자 대조가 오탐일 수 있어(답변이 파일 밖의 값을 정당하게 적은 경우) 실패의 근거로 쓰지 않는다.
 */
export const SOFT_VERIFY_GATES: ReadonlySet<VerifyGate> = new Set<VerifyGate>(['spreadsheet']);

/** PURE: 작업 시작 때의 수정 요청 횟수. */
export function initialVerifyRetries(): VerifyRetryCounts {
    return { deliverable: 0, workspace_tests: 0, spreadsheet: 0 };
}

/** 더 고쳐 달라고 할 수 없는 횟수 — 토큰 상한을 넘긴 마무리 턴의 답에 쓴다. 검사는 그대로 돌고, 실패는 그 답의 결과로 남는다. */
export const VERIFY_RETRIES_SPENT: VerifyRetryCounts = { deliverable: Infinity, workspace_tests: Infinity, spreadsheet: Infinity };

/** PURE: 되돌려 보낸 게이트의 수정 요청 횟수만 올린다. */
export function bumpVerifyRetries(counts: VerifyRetryCounts, gate: VerifyGate): VerifyRetryCounts {
    return { ...counts, [gate]: counts[gate] + 1 };
}
