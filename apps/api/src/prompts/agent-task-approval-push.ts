/**
 * 승인 대기 진입 푸시 문구 — 웹 푸시와 iOS 네이티브 푸시(APNs)가 같은 글을 쓴다(PushService.sendPush 가 둘 다 보낸다).
 * 도구 실행 승인과 질문(사람의 답을 기다림)을 나눠 쓴다. 어느 것을 고를지·질문 앞부분은 services/agent-task/approval-pending 이 정한다.
 *
 * @module prompts/agent-task-approval-push
 */

/** 푸시 한 건의 글자 — 링크(url)는 호출부가 붙인다. */
export interface ApprovalPushText {
    title: string;
    body: string;
}

/** 잘린 질문 앞부분 끝에 붙이는 생략 표시. */
export const APPROVAL_PUSH_ELLIPSIS = '…';

/**
 * 역할 모델 전환 질문의 뜻 — 도구 이름(model_switch)은 사용자에게 뜻이 없어 무엇을 묻는지를 싣는다.
 * 웹 `modelSwitch.title`·iOS `AgentTaskModelSwitchText.title` 과 같은 말이다(__tests__/web/approval-push-words 가 대조).
 */
export const MODEL_SWITCH_PUSH_SUBJECT = '배정한 모델을 지금 쓸 수 없어요';

/** 도구 실행 승인을 기다린다. */
export function getToolApprovalPendingPush(toolName: string): ApprovalPushText {
    return { title: 'OpenMake 에이전트 — 승인 필요', body: `도구 실행 승인을 기다립니다: ${toolName}` };
}

/** 사람의 답을 기다린다 — subject 는 무엇을 묻는지(질문 앞부분·질문의 뜻). 실을 것이 없으면 고정 글. */
export function getQuestionPendingPush(subject: string | null): ApprovalPushText {
    return { title: 'OpenMake 에이전트 — 답 필요', body: subject ? `답을 기다립니다: ${subject}` : '에이전트가 질문에 대한 답을 기다립니다' };
}
