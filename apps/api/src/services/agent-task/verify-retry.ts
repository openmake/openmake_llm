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
export type VerifyGate = 'deliverable' | 'workspace_tests';
export type VerifyRetryCounts = Readonly<Record<VerifyGate, number>>;

/** PURE: 작업 시작 때의 수정 요청 횟수. */
export function initialVerifyRetries(): VerifyRetryCounts {
    return { deliverable: 0, workspace_tests: 0 };
}

/** PURE: 되돌려 보낸 게이트의 수정 요청 횟수만 올린다. */
export function bumpVerifyRetries(counts: VerifyRetryCounts, gate: VerifyGate): VerifyRetryCounts {
    return { ...counts, [gate]: counts[gate] + 1 };
}
