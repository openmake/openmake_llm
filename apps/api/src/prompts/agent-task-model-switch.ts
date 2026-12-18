/**
 * 역할 모델 전환 질문·단계 기록 문구 (role-model-switch 2단계) — 규칙은 config/role-model-fallback.
 *
 * 질문의 줄글(question)은 구조를 모르는 클라이언트(CLI·iOS 구판)와 승인함 요약이 쓴다. 웹 카드는 인자의 구조(역할·모델·사유·선택지 id)를
 * 사용자 언어로 다시 그린다. 줄글로 답할 때는 번호·id·아래 라벨 중 하나로 답하면 된다(services/task-sandbox/fixed-choice-answer).
 *
 * @module prompts/agent-task-model-switch
 */
import type { ModelSwitchChoice, ModelSwitchReason, RoleModelFallbackMode } from '../config/role-model-fallback';

/** 사유 → 사용자에게 보이는 말. 없는 코드는 원문 코드를 그대로 보인다(모르는 것을 지어내지 않는다). */
const REASON_TEXT: Readonly<Partial<Record<ModelSwitchReason, string>>> = {
    INSUFFICIENT_CREDIT: '크레딧이 떨어졌어요',
    QUOTA_EXCEEDED: '사용 한도를 다 썼어요',
    INVALID_API_KEY: '키·구독·모델 접근 문제예요',
    API_KEY_DISABLED: '키·구독·모델 접근 문제예요',
    MISSING_API_KEY: '키·구독·모델 접근 문제예요',
    SUBSCRIPTION_REQUIRED: '키·구독·모델 접근 문제예요',
    MODEL_ACCESS_RESTRICTED: '키·구독·모델 접근 문제예요',
    MODEL_NOT_FOUND: '키·구독·모델 접근 문제예요',
    NO_RESPONSE: '응답이 오지 않아요(원인은 알 수 없어요)',
};

export function getModelSwitchReasonText(reason: ModelSwitchReason): string {
    return REASON_TEXT[reason] ?? `모델이 요청을 처리하지 못했어요(${reason})`;
}

/** 선택지 라벨 — 줄글 질문에 싣고, 줄글 답을 알아보는 데도 쓴다. */
export const MODEL_SWITCH_CHOICE_LABELS: Readonly<Record<ModelSwitchChoice, string>> = {
    local_once: '로컬 모델로 계속',
    local_always: '이 역할은 앞으로도 로컬로',
    retry: '다시 시도',
    abort: '작업 중단',
};

/** 역할 이름 — 카드·줄글에 보이는 말. 모르는 역할은 id 그대로. */
const ROLE_TEXT: Readonly<Record<string, string>> = { agent: '에이전트', spawn: '서브에이전트' };

export function getModelSwitchQuestion(p: { role: string; fromModel: string; toModel: string; reason: ModelSwitchReason; choices: readonly ModelSwitchChoice[] }): string {
    const lines = p.choices.map((c, i) => `${i + 1}) ${MODEL_SWITCH_CHOICE_LABELS[c]}`);
    return [
        `${ROLE_TEXT[p.role] ?? p.role} 역할에 배정한 모델 ${p.fromModel} 을(를) 지금 쓸 수 없어요 — ${getModelSwitchReasonText(p.reason)}.`,
        `로컬 모델 ${p.toModel} 로 바꿔 계속할까요?`,
        ...lines,
        '번호나 선택지 이름으로 답하세요.',
    ].join('\n');
}

/** 질문을 냈다 — 단계 기록. */
export function getModelSwitchAskedNote(fromModel: string, reason: ModelSwitchReason): string {
    return `배정 모델 ${fromModel} 을(를) 쓸 수 없음(${getModelSwitchReasonText(reason)}, ${reason}) — 로컬 모델로 바꿀지 묻습니다`;
}

/** 전환했다 — 단계 기록(model_fallback). how: 묻지 않음(설정) · 예약·트리거 · 답. */
export function getModelSwitchedNote(p: { fromModel: string; toModel: string; reason: ModelSwitchReason; how: 'auto' | 'unattended' | 'answered'; saved?: boolean }): string {
    const why = p.how === 'unattended' ? '예약·트리거 작업이라 묻지 않고'
        : p.how === 'auto' ? "설정이 '항상 로컬로 전환' 이라" : '사용자 답에 따라';
    const save = p.saved === undefined ? '' : p.saved ? ' 이 역할의 배정도 로컬 모델로 저장했습니다.' : ' 배정 저장은 실패했습니다(이번 작업만 전환).';
    return `배정 모델 ${p.fromModel} 을(를) 쓸 수 없음(${getModelSwitchReasonText(p.reason)}, ${p.reason}) — ${why} 로컬 모델 ${p.toModel} 로 계속합니다.${save}`;
}

/** 재개 — 앞서 고른 답(로컬로)을 다시 적용했다. 단계 기록(model_fallback). */
export function getModelSwitchResumedNote(fromModel: string, toModel: string): string {
    return `앞서 고른 답에 따라 배정 모델 ${fromModel} 대신 로컬 모델 ${toModel} 로 이어서 계속합니다`;
}

/** 같은 외부 모델로 다시 시도 — 단계 기록. */
export function getModelSwitchRetryNote(fromModel: string): string {
    return `사용자 답에 따라 배정 모델 ${fromModel} 로 다시 시도합니다`;
}

/** 외부 모델 호출 한도 초과(429) — 전환을 정하기 전에 기다린다(agent-task/rate-limit-wait). 단계 기록(retry)에 남기는 사유. */
export function getRateLimitWaitNote(p: { fromModel: string; waitMs: number; retryAfter: boolean }): string {
    const secs = Math.round(p.waitMs / 1000);
    return `배정 모델 ${p.fromModel} 이(가) 호출 한도에 걸렸어요(429) — ${p.retryAfter ? '서버가 알려 준 ' : ''}${secs}초 기다린 뒤 같은 모델로 다시 부릅니다`;
}

/** 전환하지 않고 멈춘다 — 단계 기록(작업 error 는 코드, 사유는 여기). */
export function getModelSwitchStoppedNote(p: { fromModel: string; reason: ModelSwitchReason; cause: 'never' | 'abort' | 'rejected' | 'timeout' }): string {
    const why: Record<typeof p.cause, string> = {
        never: "설정이 '전환하지 않음' 이라",
        abort: "사용자가 '작업 중단' 을 골라",
        rejected: '사용자가 전환 질문을 거절해',
        timeout: '전환 질문에 답이 없어',
    };
    return `배정 모델 ${p.fromModel} 을(를) 쓸 수 없음(${getModelSwitchReasonText(p.reason)}, ${p.reason}) — ${why[p.cause]} 작업을 멈춥니다`;
}

/** 방식 이름 — 로그용. */
export const ROLE_MODEL_FALLBACK_MODE_TEXT: Readonly<Record<RoleModelFallbackMode, string>> = {
    ask: '매번 묻기', auto: '항상 로컬로 전환', never: '전환하지 않음',
};
