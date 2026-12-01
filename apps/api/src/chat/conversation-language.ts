/**
 * 말이 드러나지 않는 메시지("2" · "docs, blog" · 주소만)의 말 — 대화에서 마지막으로 말이 드러난 사용자 메시지를 따른다.
 *
 * 그 메시지만 보고 정하면 한국어 대화에서 번호나 이름으로 고른 답이 영어로 나간다.
 *
 * @module chat/conversation-language
 */
import { LANGUAGE_THRESHOLDS } from '../config/runtime-limits';
import { showsLanguage } from './language-policy';

/** 대화 이력에서 보는 것 */
export type SpokenTurn = Readonly<{ role: string; content?: unknown }>;

/** 말을 판정할 글 — 이번 메시지에 말이 드러나면 그것, 아니면 이력에서 가장 가까운 것. 둘 다 없으면 null */
export function spokenText(message: string, history: readonly SpokenTurn[] | undefined): string | null {
    if (showsLanguage(message)) return message;
    // 이력은 클라이언트가 보낸 값일 수 있다(WS) — 모양을 믿지 않는다
    const turns: readonly (SpokenTurn | null | undefined)[] = Array.isArray(history) ? history.slice(-LANGUAGE_THRESHOLDS.HISTORY_LOOKBACK) : [];
    for (let i = turns.length - 1; i >= 0; i--) {
        const turn = turns[i];
        if (turn?.role === 'user' && typeof turn.content === 'string' && showsLanguage(turn.content)) return turn.content;
    }
    return null;
}
