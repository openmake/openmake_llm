/**
 * 본문 없이 끝난 채팅 답변의 안내문(하네스 C3) — 모델이 재요청까지 본문 없이(추론만 또는 아무것도 없이) 끝나면 추론을 답변으로
 * 올리지 않고(CLAUDE.md "추론만 나온 턴") 이 문장을 본문으로 보낸다. 모델이 쓴 글이 아니므로 다음 턴 이력에서 뺀다(external-messages) —
 * 이력에 남기면 모델이 그 모양을 흉내 낸다(#2136).
 *
 * @module prompts/chat-empty-answer
 */
import { resolvePromptLocale } from '../chat/language-policy';

const EMPTY_ANSWER_NOTICE = {
    ko: '답변을 끝까지 만들지 못했어요. 같은 메시지를 다시 보내 주세요.',
    en: "I couldn't finish an answer this time. Please send your message again.",
} as const;

/** 사용자 언어의 안내문 — 한국어가 아니면 영어. */
export function getEmptyAnswerNotice(langCode: string | undefined): string {
    return resolvePromptLocale(langCode ?? 'ko') === 'ko' ? EMPTY_ANSWER_NOTICE.ko : EMPTY_ANSWER_NOTICE.en;
}

/** PURE: 이력의 답변이 이 안내문인가 — 모델에게 보내는 이력에서 뺄 때 쓴다. */
export function isEmptyAnswerNotice(text: unknown): boolean {
    return typeof text === 'string' && Object.values(EMPTY_ANSWER_NOTICE).includes(text.trim() as never);
}
