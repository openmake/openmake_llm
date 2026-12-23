/**
 * updateUser 의 UPDATE 문 조립과 저장 — user-manager.ts 에서 분리(파일 크기 가드).
 *
 * @module data/user-manager-update
 */
import type { Pool } from 'pg';
import type { UserRole } from './user-manager';
import { assertNotLastActiveAdmin } from './last-admin-guard';
import { withTransaction } from './retry-wrapper';
import { cutTokensWith, raiseTokensValidAfter } from './user-manager-token-invalidation';

type UserUpdates = { email?: string; role?: UserRole; is_active?: boolean; password?: string };

/**
 * 갱신을 저장한다. 비밀번호를 바꾸면 같은 UPDATE 로 이전 토큰을 끊는다(다음 초 경계 — 보안 점검 H-10).
 * @returns 행을 바꿨는지
 */
export async function saveUserUpdate(pool: Pool, userId: string, updates: UserUpdates, passwordHash: string | undefined): Promise<boolean> {
    // 마지막 활성 관리자 보호(2026-11-07 점검) — 가드와 UPDATE 를 한 트랜잭션으로.
    const save = (password?: { hash: string; cutAt: Date }) => withTransaction(pool, async (client) => {
        await assertNotLastActiveAdmin(client, userId, { role: updates.role, is_active: updates.is_active });
        const { sql, params } = buildUpdateUserStatement(userId, updates, password);
        return (await client.query(sql, params)).rowCount;
    });
    if (passwordHash === undefined) return ((await save()) ?? 0) > 0;
    return (await cutTokensWith(userId, (cutAt) => save({ hash: passwordHash, cutAt }))) !== null;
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
