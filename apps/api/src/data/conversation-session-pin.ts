/**
 * 대화 고정(227) — conversation_sessions.pinned_at 한 칸이 고정 여부와 고정 묶음 안의 순서(고정한 시각)를 함께 담는다.
 * 목록이 고정 대화를 먼저 골라 담는 규칙과 세션 상한 축출에서 고정 대화를 뒤로 미루는 규칙은 conversation-sessions 에 있다.
 */
import { getPool } from './models/unified-database';
import { CONVERSATION_LIMITS } from '../config/runtime-limits';

/** 고정 상한에 닿아 고정하지 못했다 — 컨트롤러가 409 PIN_LIMIT 로 바꾼다 */
export class SessionPinLimitError extends Error {}

/**
 * 대화 고정 · 풀기 — 세션 소유자(userId) 확인은 호출부(컨트롤러)가 먼저 한다. 여기서는 그 소유자의 고정 수로 상한만 본다.
 * 이미 고정된 대화를 다시 고정하면 처음 고정한 시각을 그대로 둔다(순서가 바뀌지 않는다). 상한은 한 문장 안에서 세어
 * 거의 같은 때의 두 요청이 상한을 함께 넘기기 어렵게 한다. 고정해도 updated_at 은 그대로다(최근 대화 순서를 흔들지 않는다).
 * 반환은 바뀐 뒤의 고정 시각(풀면 null), 세션이 없으면 undefined.
 */
export async function setSessionPinned(
    sessionId: string,
    userId: string,
    pinned: boolean,
    maxPinned: number = CONVERSATION_LIMITS.MAX_PINNED_PER_USER,
): Promise<string | null | undefined> {
    const pool = getPool();
    if (!pinned) {
        const r = await pool.query<{ pinned_at: Date | null }>(
            'UPDATE conversation_sessions SET pinned_at = NULL WHERE id = $1 AND user_id = $2 RETURNING pinned_at',
            [sessionId, userId],
        );
        return r.rows[0] ? null : undefined;
    }
    const r = await pool.query<{ pinned_at: Date | string }>(
        `UPDATE conversation_sessions SET pinned_at = COALESCE(pinned_at, NOW())
         WHERE id = $1 AND user_id = $2
           AND (pinned_at IS NOT NULL
                OR (SELECT count(*) FROM conversation_sessions p WHERE p.user_id = $2 AND p.pinned_at IS NOT NULL) < $3)
         RETURNING pinned_at`,
        [sessionId, userId, maxPinned],
    );
    if (r.rows[0]) return new Date(r.rows[0].pinned_at).toISOString();
    const exists = await pool.query('SELECT 1 FROM conversation_sessions WHERE id = $1 AND user_id = $2', [sessionId, userId]);
    if ((exists.rowCount ?? 0) === 0) return undefined;
    throw new SessionPinLimitError(`대화는 최대 ${maxPinned}개까지 고정할 수 있습니다`);
}
