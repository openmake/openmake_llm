/**
 * 선택지가 정해진 질문형 승인 — 서버가 질문 인자에 `answerChoices`(선택지 id 목록)와 `answerChoiceLabels`(id → 라벨)를 실은 질문.
 *
 * 답변 채널은 글 하나다(질문형 승인과 같다). 웹 카드는 id 를 보내고, 구조를 모르는 클라이언트(CLI·iOS 구판)는 줄글 질문을 보고
 * 번호·라벨로 답한다. 어느 쪽이든 id 하나로 알아본다 — 알아보지 못한 답은 승인 라우트가 받지 않는다(질문은 그대로 남는다).
 * 모델이 만드는 질문(ask_human)은 인자를 정규화하므로(ask-human) 이 필드를 실을 수 없다.
 *
 * @module services/task-sandbox/fixed-choice-answer
 */
import { FIXED_CHOICE_NUMBER_PATTERN } from '../../config/agent-task-tools';

/** 질문 인자의 선택지 id 목록 — 없거나 모양이 다르면 null(자유 답 질문). */
export function fixedAnswerChoices(args: Record<string, unknown> | null | undefined): string[] | null {
    const raw = args?.answerChoices;
    if (!Array.isArray(raw)) return null;
    const ids = raw.filter((c): c is string => typeof c === 'string' && c.length > 0);
    return ids.length > 0 ? ids : null;
}

const norm = (s: string): string => s.trim().toLowerCase();

/**
 * PURE: 답변 글 → 선택지 id. id 그대로 · 1부터 센 번호(`2`, `2)`, `2.`, `2번`) · 라벨(대소문자·앞뒤 공백 무시) 순으로 본다.
 * 선택지가 정해진 질문이 아니면 null, 알아보지 못하면 null.
 */
export function resolveFixedChoiceAnswer(text: string, args: Record<string, unknown> | null | undefined): string | null {
    const ids = fixedAnswerChoices(args);
    if (!ids) return null;
    const t = norm(text);
    if (!t) return null;
    const byId = ids.find((id) => norm(id) === t);
    if (byId) return byId;
    const num = FIXED_CHOICE_NUMBER_PATTERN.exec(t);
    if (num) {
        const i = Number(num[1]) - 1;
        return i >= 0 && i < ids.length ? ids[i] : null;
    }
    const labels = args?.answerChoiceLabels;
    if (labels && typeof labels === 'object') {
        const map = labels as Record<string, unknown>;
        return ids.find((id) => typeof map[id] === 'string' && norm(map[id] as string) === t) ?? null;
    }
    return null;
}
