/**
 * 채팅 승인 — 이 대화에서 계속 허용한 묶음(236 chat_approval_grants).
 *
 * (대화, 사용자, 묶음 열쇠) 한 행이 사용자의 선택 하나다. 열쇠가 무엇을 가리키는지(외부 도구 서버 id)는 호출부
 * (services/chat-service/chat-approval-grant)가 정하고, 여기는 넣고 보고 지우기만 한다. 실패는 그대로 던진다 —
 * 읽지 못했을 때 묻는 쪽으로 돌리는 것은 호출부 몫이다.
 *
 * @module data/chat-approval-grants
 */
import { getPool } from './models/unified-database';

/** 묶음 하나를 가리키는 값 — 사용자가 다르면 같은 대화라도 다른 기록이다 */
export interface ChatApprovalGrantKey {
    sessionId: string;
    userId: string;
    scopeKey: string;
}

/** 남긴다. 이미 있으면 처음 고른 기록을 그대로 두고 false — 호출부가 방금 만든 것만 되돌릴 수 있게. */
export async function insertChatApprovalGrant(grant: ChatApprovalGrantKey & { scopeLabel: string }): Promise<boolean> {
    const r = await getPool().query(
        `INSERT INTO chat_approval_grants (session_id, user_id, scope_key, scope_label)
         VALUES ($1, $2, $3, $4) ON CONFLICT (session_id, user_id, scope_key) DO NOTHING`,
        [grant.sessionId, grant.userId, grant.scopeKey, grant.scopeLabel],
    );
    return (r.rowCount ?? 0) > 0;
}

export async function hasChatApprovalGrant({ sessionId, userId, scopeKey }: ChatApprovalGrantKey): Promise<boolean> {
    const r = await getPool().query(
        'SELECT 1 FROM chat_approval_grants WHERE session_id = $1 AND user_id = $2 AND scope_key = $3',
        [sessionId, userId, scopeKey],
    );
    return r.rows.length > 0;
}

/** 취소한다. 지운 기록의 표시 이름, 없었으면 null. */
export async function deleteChatApprovalGrant({ sessionId, userId, scopeKey }: ChatApprovalGrantKey): Promise<string | null> {
    const r = await getPool().query<{ scope_label: string }>(
        'DELETE FROM chat_approval_grants WHERE session_id = $1 AND user_id = $2 AND scope_key = $3 RETURNING scope_label',
        [sessionId, userId, scopeKey],
    );
    return r.rows[0]?.scope_label ?? null;
}
