/**
 * updateUser 의 UPDATE 문 조립과 저장 — user-manager.ts 에서 분리(파일 크기 가드).
 *
 * @module data/user-manager-update
 */
import type { Pool } from 'pg';
import type { UserRole } from './user-manager';
import { assertNotLastActiveAdmin } from './last-admin-guard';
import { unlinkOAuthIdentities } from './oauth-identities';
import { cancelUserTasks } from './user-delegated-access';
import { withTransaction, type TransactionClient } from './retry-wrapper';
import { cutTokensWith, raiseTokensValidAfter } from './user-manager-token-invalidation';

type UserUpdates = { email?: string; role?: UserRole; is_active?: boolean; password?: string };

/**
 * 갱신을 저장한다. 비밀번호를 바꾸면 같은 UPDATE 로 이전 토큰을 끊고(다음 초 경계 — 보안 점검 H-10), 비활성화하면 같은
 * 트랜잭션에서 끝나지 않은 작업을 취소한다(가드가 사용자 행을 잠가 그 사이 새 작업이 들어오지 못한다 — H-11). 이메일이 바뀌면
 * OAuth 신원도 함께 푼다.
 * @returns 취소한 작업 — 바꿀 행이 없으면 null
 */
export async function saveUserUpdate(pool: Pool, userId: string, updates: UserUpdates, passwordHash: string | undefined): Promise<{ cancelledTaskIds: string[] } | null> {
    let cancelledTaskIds: string[] = [];
    // 마지막 활성 관리자 보호(2026-11-07 점검) — 가드와 UPDATE 를 한 트랜잭션으로.
    const save = (password?: { hash: string; cutAt: Date }) => withTransaction(pool, async (client) => {
        await assertNotLastActiveAdmin(client, userId, { role: updates.role, is_active: updates.is_active });
        if (updates.email !== undefined && await isEmailChanging(client, userId, updates.email)) await unlinkOAuthIdentities(client, userId);
        const { sql, params } = buildUpdateUserStatement(userId, updates, password);
        const { rowCount } = await client.query(sql, params);
        if (rowCount && updates.is_active === false) cancelledTaskIds = await cancelUserTasks(client, userId);
        return rowCount;
    });
    const saved = passwordHash === undefined
        ? await save()
        : await cutTokensWith(userId, (cutAt) => save({ hash: passwordHash, cutAt }));
    return saved ? { cancelledTaskIds } : null;
}

/**
 * 이메일이 실제로 다른 값이 되는가 — 그러면 OAuth 로그인도 새 이메일을 따라가야 하므로 이전 사람의 신원을 푼다(계정을 넘겨준 경우).
 * 행을 잠가, 이전 이메일로 계정을 찾은 로그인이 그 사이 신원을 적지 못하게 한다(data/oauth-identities linkOAuthIdentity).
 */
async function isEmailChanging(client: TransactionClient, userId: string, email: string): Promise<boolean> {
    const { rows } = await client.query(`SELECT COALESCE(NULLIF(email, ''), username) AS email FROM users WHERE id = $1 FOR UPDATE`, [userId]);
    const current = rows[0] as { email: string } | undefined;
    return current !== undefined && current.email !== email;
}

/** password 는 updates.password 가 있을 때만 — hash 는 호출부가 bcrypt 로 만든 값, cutAt 은 이전 토큰을 끊을 시각(cutTokensWith) */
export function buildUpdateUserStatement(
    userId: string,
    updates: UserUpdates,
    password: { hash: string; cutAt: Date } | undefined,
): { sql: string; params: (string | number | boolean | Date)[] } {
    const sets: string[] = ['updated_at = $1'];
    const params: (string | number | boolean | Date)[] = [new Date().toISOString()];
    let paramIdx = 2;

    if (updates.email !== undefined) {
        sets.push(`username = $${paramIdx++}`);
        params.push(updates.email);
        sets.push(`email = $${paramIdx++}`);
        params.push(updates.email);
    }
    if (updates.role !== undefined) {
        sets.push(`role = $${paramIdx++}`);
        params.push(updates.role);
    }
    if (updates.is_active !== undefined) {
        sets.push(`is_active = $${paramIdx++}`);
        params.push(updates.is_active);
    }
    if (password) {
        sets.push(`password_hash = $${paramIdx++}`);
        params.push(password.hash);
        // 보안 점검 A2 — 관리자 재설정도 같은 UPDATE 로 이전 토큰을 끊는다.
        sets.push(raiseTokensValidAfter(`$${paramIdx++}`));
        params.push(password.cutAt);
    }

    params.push(userId);
    return { sql: `UPDATE users SET ${sets.join(', ')} WHERE id = $${paramIdx}`, params };
}
