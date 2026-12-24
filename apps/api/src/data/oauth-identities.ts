/**
 * OAuth 신원(user_oauth_identities, 마이그레이션 240) — 제공자의 사용자 번호(subject)로 계정을 찾는다.
 *
 * 이메일은 제공자 쪽에서 바뀌거나 다른 사람에게 다시 주어질 수 있다. 그래서 한 번 로그인한 신원은 사용자 번호로 기억하고,
 * 이메일은 아직 적힌 신원이 없을 때만 쓴다. 판정은 services/AuthService findOrCreateOAuthUser.
 *
 * 신원 행은 로그인 수단이다 — 계정의 자격증명을 폐기할 때(user-email-verification)와 관리자가 이메일을 바꿀 때(user-manager-update)
 * 함께 지운다. 본인은 설정 화면에서 하나씩 끊는다(controllers/auth-identities). 계정을 지우면 외래 키가 지운다.
 *
 * @module data/oauth-identities
 */
import { withTransaction, type TransactionClient } from './retry-wrapper';
import { getPool } from './models/unified-database';
import { hasKnownPassword } from './user-password-check';

export type OAuthProvider = 'google' | 'github' | 'kakao';

/** 이메일로 찾은 계정이 이미 같은 제공자의 다른 신원 것이다 — 합치지 않고 로그인을 거절한다 */
export class OAuthIdentityConflictError extends Error {
    constructor(provider: OAuthProvider, userId: string) {
        super(`이 계정에는 ${provider} 의 다른 신원이 연결되어 있습니다 (user=${userId})`);
        this.name = 'OAuthIdentityConflictError';
    }
}

/** 이 신원으로 로그인한 적이 있는 계정 — 없으면 null */
export async function findOAuthIdentityUserId(provider: OAuthProvider, subject: string): Promise<string | null> {
    const { rows } = await getPool().query<{ user_id: string }>(
        'SELECT user_id FROM user_oauth_identities WHERE provider = $1 AND subject = $2', [provider, subject]);
    return rows[0]?.user_id ?? null;
}

/**
 * 이메일로 찾은 계정에 신원을 적는다. 동시에 온 같은 콜백이 먼저 적었으면 그대로 둔다.
 * 계정을 찾은 뒤 관리자가 이메일을 바꿨을 수 있어, 그 이메일이 아직 그 계정의 것일 때만 적는다 — 행을 잠가 이메일 변경과 줄을 선다.
 * @throws OAuthIdentityConflictError 적지 못했을 때 — 그 계정에 같은 제공자의 다른 신원이 있거나, 이메일이 그 사이 바뀌었다
 */
export async function linkOAuthIdentity(provider: OAuthProvider, subject: string, account: { userId: string; email: string }): Promise<void> {
    await getPool().query(
        `INSERT INTO user_oauth_identities (provider, subject, user_id)
         SELECT $1, $2, id FROM users WHERE id = $3 AND COALESCE(NULLIF(email, ''), username) = $4 FOR SHARE
         ON CONFLICT DO NOTHING`,
        [provider, subject, account.userId, account.email],
    );
    if (await findOAuthIdentityUserId(provider, subject) !== account.userId) throw new OAuthIdentityConflictError(provider, account.userId);
}

/** 그 계정의 신원을 모두 지운다 — 다음 OAuth 로그인은 다시 이메일로 계정을 찾는다 */
export async function unlinkOAuthIdentities(tx: Pick<TransactionClient, 'query'>, userId: string): Promise<void> {
    await tx.query('DELETE FROM user_oauth_identities WHERE user_id = $1', [userId]);
}

export interface LinkedOAuthIdentity {
    provider: string;
    connectedAt: Date;
}

/** 그 계정에 연결된 신원 — 먼저 연결한 것부터 */
export async function listOAuthIdentities(userId: string): Promise<LinkedOAuthIdentity[]> {
    const { rows } = await getPool().query<LinkedOAuthIdentity>(
        'SELECT provider, created_at AS "connectedAt" FROM user_oauth_identities WHERE user_id = $1 ORDER BY created_at, provider', [userId]);
    return rows;
}

/** 이 제공자를 끊어도 로그인할 다른 신원이 남는가. 서버에 설정되지 않은 제공자(usable 밖)는 로그인할 수 없어 세지 않는다 */
export function keepsLoginMethod(linked: readonly string[], provider: string, usable: readonly string[]): boolean {
    return linked.some((other) => other !== provider && usable.includes(other));
}

export type UnlinkResult = 'unlinked' | 'not_linked' | 'last_login_method';

/**
 * 본인이 신원 하나를 끊는다. 비밀번호가 확인되지 않고 다른 신원도 없으면 끊지 않는다 — 계정에 들어갈 길이 없어진다.
 * 사용자 행을 잠가 신원 연결(linkOAuthIdentity)·다른 끊기와 줄을 선다 — 두 신원을 동시에 끊어도 하나는 남는다.
 */
export async function unlinkOAuthIdentity(userId: string, provider: string, usable: readonly string[]): Promise<UnlinkResult> {
    return withTransaction(getPool(), async (tx) => {
        await tx.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
        const { rows } = await tx.query('SELECT provider FROM user_oauth_identities WHERE user_id = $1', [userId]);
        const linked = (rows as { provider: string }[]).map((r) => r.provider);
        if (!linked.includes(provider)) return 'not_linked';
        if (!keepsLoginMethod(linked, provider, usable) && !(await hasKnownPassword(userId, tx))) return 'last_login_method';
        await tx.query('DELETE FROM user_oauth_identities WHERE user_id = $1 AND provider = $2', [userId, provider]);
        return 'unlinked';
    });
}
