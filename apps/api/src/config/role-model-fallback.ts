/**
 * 역할 모델 전환 결정 (설계 role-model-switch-approval 2단계, 2026-12-18) — 배정한 외부 역할 모델을 쓸 수 없게 됐을 때
 * 내부(로컬) 모델로 바꿀지를 정하는 규칙과 질문 선택지.
 *
 * - 방식(mode): `ask`(질문 카드로 묻고 주차) · `auto`(묻지 않고 전환 — 종전 동작) · `never`(전환하지 않고 사유를 실어 실패).
 *   사용자 설정 `users.preferences.roleModelFallback` > 관리자 기본값(system_settings `ROLE_MODEL_FALLBACK_DEFAULT`, 기본 ask),
 *   그 위에 조직 하한(`ROLE_MODEL_FALLBACK_MIN`)이 **더 제한하는 쪽으로만** 덮는다(auto < ask < never).
 *   예약·트리거로 만든 작업은 답할 사람이 없어 설정과 무관하게 auto.
 * - 사유: provider 오류 코드(providers/provider-errors)가 있으면 그 코드, 무응답이면 `NO_RESPONSE` — 무응답을 잔액 소진으로 적지 않는다.
 *   ProviderErrorCode 를 늘리지 않으려고 전환 사유 전용 타입을 둔다(소비처 7곳 규칙).
 *
 * @module config/role-model-fallback
 */
import type { ProviderErrorCode } from '../providers/provider-errors';

export const ROLE_MODEL_FALLBACK_MODES = ['ask', 'auto', 'never'] as const;
export type RoleModelFallbackMode = typeof ROLE_MODEL_FALLBACK_MODES[number];

/** 관리자 기본값이 비었거나 잘못됐을 때 — 사용자 결정(2026-12-18): 매번 묻기 */
export const ROLE_MODEL_FALLBACK_DEFAULT_MODE: RoleModelFallbackMode = 'ask';

/** 사용자 설정 키(users.preferences) */
export const ROLE_MODEL_FALLBACK_PREFERENCE_KEY = 'roleModelFallback';

/** 엄격도 — 클수록 전환을 덜 한다. 조직 하한과의 병합은 max(org-policy-registry 의 승인 하한과 같은 규칙). */
export const ROLE_MODEL_FALLBACK_STRICTNESS: Readonly<Record<RoleModelFallbackMode, number>> = { auto: 0, ask: 1, never: 2 };

export function isRoleModelFallbackMode(v: unknown): v is RoleModelFallbackMode {
    return typeof v === 'string' && (ROLE_MODEL_FALLBACK_MODES as readonly string[]).includes(v);
}

/** 사람이 지켜보지 않는 실행의 출처 — 예약 실행기·트리거가 만든 작업. `agent_tasks.unattended_origin`(233)의 값(DB CHECK 와 같다). */
export const AGENT_TASK_UNATTENDED_ORIGINS = ['schedule', 'trigger'] as const;
export type AgentTaskUnattendedOrigin = typeof AGENT_TASK_UNATTENDED_ORIGINS[number];

/** PURE: 실행 입력·행 값(NULL·알 수 없는 문자열 포함) → 무인 출처. 아니면 undefined(사람이 만든 작업). */
export function unattendedOriginOf(v: unknown): AgentTaskUnattendedOrigin | undefined {
    return typeof v === 'string' && (AGENT_TASK_UNATTENDED_ORIGINS as readonly string[]).includes(v) ? v as AgentTaskUnattendedOrigin : undefined;
}

/**
 * PURE: 작업에 적용할 전환 방식 — 무인 실행이면 auto, 아니면 (사용자 설정 ?? 관리자 기본값)과 조직 하한 중 더 엄격한 쪽.
 * 잘못된 값은 없는 것으로 본다.
 */
export function resolveRoleModelFallbackMode(p: { unattended: boolean; user?: unknown; systemDefault?: unknown; orgMin?: unknown }): RoleModelFallbackMode {
    if (p.unattended) return 'auto';
    const base = isRoleModelFallbackMode(p.user) ? p.user
        : isRoleModelFallbackMode(p.systemDefault) ? p.systemDefault : ROLE_MODEL_FALLBACK_DEFAULT_MODE;
    if (!isRoleModelFallbackMode(p.orgMin)) return base;
    return ROLE_MODEL_FALLBACK_STRICTNESS[p.orgMin] > ROLE_MODEL_FALLBACK_STRICTNESS[base] ? p.orgMin : base;
}

/** 전환 사유 — provider 오류 코드 또는 무응답. */
export type ModelSwitchReason = ProviderErrorCode | 'NO_RESPONSE';

/** 무응답 사유 — 감시가 첫 응답 기한을 재시도까지 넘겼다(원인은 알 수 없다). */
export const MODEL_SWITCH_NO_RESPONSE: ModelSwitchReason = 'NO_RESPONSE';

/** 저장된 질문에서 사유를 읽지 못했을 때 — 이어받기 단계 기록용(모르는 사유를 지어내지 않는다). */
export const MODEL_SWITCH_UNKNOWN_REASON: ModelSwitchReason = 'UPSTREAM_ERROR';

/** 질문형 승인의 도구 이름 — config/tool-policy 의 HITL_ALWAYS_WAIT_TOOLS·웹 lib/hitl-question 과 짝. 모델에게 주는 도구가 아니다. */
export const MODEL_SWITCH_QUESTION_TOOL = 'model_switch';

/**
 * 질문 선택지 — 답변 글은 이 id 다(웹 카드가 id 를 보낸다, 줄글 답은 번호·라벨로도 받는다).
 * local_once: 이 작업만 전환 · local_always: 전환 + 그 역할 배정을 로컬로 저장 · retry: 같은 외부 모델로 한 번 더 · abort: 작업 중단
 */
export const MODEL_SWITCH_CHOICES = ['local_once', 'local_always', 'retry', 'abort'] as const;
export type ModelSwitchChoice = typeof MODEL_SWITCH_CHOICES[number];

/** 묻는 횟수가 상한에 닿은 뒤에는 '다시 시도' 를 빼고 묻는다 — 같은 실패의 끝없는 반복을 막는다. */
export function modelSwitchChoicesFor(askedBefore: number, askMax: number): ModelSwitchChoice[] {
    return askedBefore + 1 >= askMax ? MODEL_SWITCH_CHOICES.filter((c) => c !== 'retry') : [...MODEL_SWITCH_CHOICES];
}

/**
 * 전환하지 않고 끝낸 작업의 error 코드 — config/agent-task-failure-class 에서 llm_error.
 * REFUSED: 설정이 '전환하지 않음' · STOPPED: 질문에 '작업 중단'·거절·응답 없음(주차 없는 만료).
 * 사유(INSUFFICIENT_CREDIT·NO_RESPONSE 등)는 직전 단계 기록(model_switch)에 남는다.
 */
export const ROLE_MODEL_SWITCH_REFUSED_ERROR = 'role_model_switch_refused';
export const ROLE_MODEL_SWITCH_STOPPED_ERROR = 'role_model_switch_stopped';
