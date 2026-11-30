/**
 * 도구가 사용자에게 보이라고 한 조각(설치 확인 링크 등) — 도구 결과 메시지에 실어 두었다가 작업 결과 끝에 붙인다.
 * 모델이 옮겨 적기를 기대하지 않는다. 대화에 실려 있어 재개·압축·이어가기를 지나도 남는다.
 *
 * @module services/agent-task/tool-answers
 */
import type { ChatMessage } from '../../llm/types';

const answersIn = (messages: readonly ChatMessage[]): string[] => [...new Set(messages.flatMap((m) => m.toolAnswers ?? []))];

/** 버리는 메시지의 조각을 대신 들어설 메시지로 옮긴다 */
export function carryToolAnswers(messages: readonly ChatMessage[]): Pick<ChatMessage, 'toolAnswers'> {
    const answers = answersIn(messages);
    return answers.length > 0 ? { toolAnswers: answers } : {};
}

/** 본문에 없는 조각을 끝에 붙인다 */
export function withToolAnswers(body: string, conversation: readonly ChatMessage[] | undefined): string {
    const missing = answersIn(conversation ?? []).filter((a) => !body.includes(a));
    return missing.length > 0 ? [body, ...missing].filter(Boolean).join('\n\n') : body;
}
