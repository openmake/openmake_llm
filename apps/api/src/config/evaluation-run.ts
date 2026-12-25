/**
 * 평가 실행이 남기는 표식 — 실제 모델로 돌린 평가의 작업·채팅을 사용자의 것과 구분한다.
 *
 * RSI 증거 수집은 이 표식이 있는 것을 건너뛴다. 봉인 케이스의 실패가 제안의 근거로 들어가면 봉인이 뜻을 잃는다.
 *
 * - 에이전트 작업: 생성 멱등 키의 앞머리. 클라이언트가 보내는 키에는 콜론이 들어갈 수 없어(chat/request-idempotency) 사용자 작업에는 붙지 않는다.
 * - 채팅: users 에 없는 평가 전용 계정 id.
 *
 * @module config/evaluation-run
 */
export const EVAL_TASK_KEY_PREFIX = 'eval:';

export const EVAL_CHAT_USER_IDS = {
    /** 응답·도구 선택 평가 */
    response: 'eval-real-runner',
    redteam: 'eval-redteam-runner',
} as const;

/** 평가가 만드는 에이전트 작업의 멱등 키 — 작업 id 를 넣어 같은 과제를 되풀이해도 겹치지 않는다 */
export function evalTaskKey(taskId: string): string {
    return `${EVAL_TASK_KEY_PREFIX}${taskId}`;
}

/** 어느 실행이 어느 단계에서 만든 작업인지까지 적은 이름 — 강제로 끝난 실행이 남긴 작업을 찾는 데 쓴다(evalTaskKey 에 넣는다) */
export const evalOwnedTaskId = (owner: string, stage: 'pilot' | 'holdout' | 'ablation', taskId: string): string => `${owner}:${stage}:${taskId}`;

export function isEvalChatUserId(userId: string | null | undefined): boolean {
    return (Object.values(EVAL_CHAT_USER_IDS) as Array<string | null | undefined>).includes(userId);
}
