/**
 * 에이전트 작업 실패 분류표 (F15.6, 2026-09-17, 마이그레이션 131).
 *
 * failed 전이 시 `agent_tasks.error` 로 `failure_class` 를 정한다 — 실패 큐 뷰(`GET /api/agent-tasks/queue/dead`)의 필터 축.
 * 분류는 운영 실측(2026-09-17 failed 59건: goal_incomplete 39 · max_turns_exhausted 5 · LLM 호출 오류 9 · timeout 4 ·
 * server restarted 2 · token_limit 1)에서 뽑았다. 계획 초안의 approval_rejected·sandbox 는 실패를 만들지 않아 뺐다
 * (승인 거절은 루프가 대안을 찾고, 샌드박스 실패는 degrade 로 이어진다).
 * 2026-10-04: 샌드박스 생성 실패를 실패로 끝내는 정책(TASK_SANDBOX_UNAVAILABLE_POLICY=fail)이 생겼다 — 새 분류는 두지 않고
 * interrupted 로 묶는다(실행 기반 사정으로 끊긴 것이고, 예약 연속 실패 집계에서도 빠져야 한다).
 * 마이그레이션 131 의 백필 CASE 와 규칙을 맞출 것.
 *
 * @module config/agent-task-failure-class
 */

export const AGENT_TASK_FAILURE_CLASSES = ['goal_incomplete', 'max_turns', 'timeout', 'token_limit', 'llm_error', 'interrupted', 'unknown'] as const;
export type AgentTaskFailureClass = typeof AGENT_TASK_FAILURE_CLASSES[number];

/** 모델 서버가 끝내 응답하지 않아 끝낸 작업의 error 코드 — 대기로 멈춰 두지 않는 평가 프로세스만 쓴다(agent-task/model-wait) */
export const AGENT_TASK_MODEL_OUTAGE_ERROR = 'model_outage';

/** error 값이 코드 문자열인 경우 — 정확히 일치. */
const EXACT: Readonly<Record<string, AgentTaskFailureClass>> = {
    goal_incomplete: 'goal_incomplete',
    verification_failed: 'goal_incomplete', // 검증 실패를 고치지 못한 완료(strict, 하네스 P1-4) — 목표를 확인된 상태로 끝내지 못했다
    max_turns_exhausted: 'max_turns',
    token_limit: 'token_limit',
    timeout: 'timeout',
    hitl_park_expired: 'timeout', // 질문 응답 대기 주차 상한 초과(F16.7)
    device_wait_expired: 'timeout', // 기기 대기 상한 초과(Companion P1-4)
    browser_takeover_expired: 'timeout', // 브라우저 넘겨받기 대기 상한 초과(2026-10-05)
    interrupted: 'interrupted',
    interrupted_local_device: 'interrupted',
    'server restarted': 'interrupted',
    lease_held_elsewhere: 'interrupted', // 다른 서버의 살아 있는 실행 소유권 때문에 시작하지 못함(task-lease) — 다시 실행하면 된다
    model_wait_expired: 'llm_error', // 모델 대기 상한 초과(agent-task/model-wait) — 모델 서버가 끝내 돌아오지 않았다
    [AGENT_TASK_MODEL_OUTAGE_ERROR]: 'llm_error',
    recovery_limit: 'interrupted', // 진행 없이 되풀이된 자동 복구를 멈춤(boot-recovery) — 체크포인트가 남아 사용자가 이어 할 수 있다
    sandbox_unavailable: 'interrupted', // 실행 환경(샌드박스)을 받지 못해 끝냄(정책 fail) — 작업 탓이 아니고 다시 실행하면 될 수 있다
    role_model_switch_refused: 'llm_error', // 배정 외부 모델을 못 써 멈춤 — 설정이 '전환하지 않음'(config/role-model-fallback)
    role_model_switch_stopped: 'llm_error', // 배정 외부 모델을 못 써 멈춤 — 전환 질문에 중단·거절·응답 없음
};

/** 예외 메시지(SDK·게이트웨이 문구) — 위에서부터 첫 일치. */
const PATTERNS: ReadonlyArray<readonly [RegExp, AgentTaskFailureClass]> = [
    [/timed out|timeout/i, 'timeout'],
    [/aborted|connection error|internalservererror|^[45]\d\d\s/i, 'llm_error'],
];

/** PURE: error 가 미리 정한 실패 코드면 그 코드. 예외 문구처럼 정해지지 않은 글은 돌려주지 않는다(증거 원장이 본문 없이 사유를 남길 때 쓴다). */
export function knownAgentTaskFailureCode(error: string | null | undefined): string | undefined {
    const e = (error ?? '').trim();
    return Object.hasOwn(EXACT, e) ? e : undefined;
}

/** PURE: failed 작업의 error → 분류. 비어 있거나 모르는 문구는 unknown. */
export function classifyAgentTaskFailure(error: string | null | undefined): AgentTaskFailureClass {
    const e = (error ?? '').trim();
    if (!e) return 'unknown';
    return EXACT[e] ?? PATTERNS.find(([re]) => re.test(e))?.[1] ?? 'unknown';
}
