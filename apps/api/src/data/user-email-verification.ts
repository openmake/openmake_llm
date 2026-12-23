/**
 * 이메일 소유 확인(보안 점검 A1-1) — users.email_verified_at(마이그레이션 237) 기록과 미확인 계정의 자격증명 폐기.
 *
 * 셀프 가입은 이메일 소유를 확인하지 않으므로, 남의 주소로 먼저 가입해 둔 계정에 주인의 OAuth 로그인이 붙을 수 있다.
 * 그때 먼저 심어 둔 비밀번호·토큰·API 키가 살아 있으면 두 사람이 한 계정을 쓰게 된다 — 붙이기 전에 전부 폐기한다.
 * 호출부: data/user-manager.ts(계정 생성·resetUnverifiedAccount), 판정은 services/AuthService.ts findOrCreateOAuthUser.
 *
 * @module data/user-email-verification
 */
import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { getPool } from './models/unified-database';
import { withTransaction } from './retry-wrapper';
import { emitUserAuthRevoked } from './user-manager-auth-revocation';
import { getLocalBridgeRegistry } from '../services/local-bridge/registry';
import { createLogger } from '../utils/logger';

const logger = createLogger('UserEmailVerification');

/** 아무도 모르는 비밀번호의 바이트 수 */
const RANDOM_PASSWORD_BYTES = 32;

/**
 * 새로 만든 계정을 확인됨으로 적는다(OAuth 신규·첫 실행 관리자·관리자가 만든 계정).
 * 실패해도 계정 생성은 그대로 둔다 — NULL 은 "미확인"이라 다음 OAuth 로그인이 자격증명을 다시 정리할 뿐이고,
 * 던지면 이미 만들어진 계정을 두고 생성 실패로 응답하게 된다(237 미적용 DB 의 부팅 관리자 생성도 막힌다).
 */
export async function markEmailVerified(userId: string): Promise<void> {
    try {
        await getPool().query('UPDATE users SET email_verified_at = NOW() WHERE id = $1 AND email_verified_at IS NULL', [userId]);
    } catch (err) {
        logger.warn(`이메일 확인 시각 기록 실패 — 미확인으로 남긴다(user=${userId}): ${err instanceof Error ? err.message : String(err)}`);
    }
}

/**
 * 미확인 계정의 비밀번호·토큰·API 키를 한 트랜잭션으로 폐기하고 확인됨으로 적는다. 소켓·브리지 연결은 COMMIT 뒤에 닫는다.
 * 조건(email_verified_at IS NULL)을 UPDATE 에 넣어, 동시에 들어온 두 콜백 중 하나만 폐기한다.
 * @returns 폐기한 API 키 수 — 이미 확인된 계정이면 아무것도 바꾸지 않고 null
 */
export async function resetUnverifiedAccount(userId: string, bcryptRounds: number): Promise<{ revokedApiKeys: number } | null> {
    const passwordHash = await bcrypt.hash(randomBytes(RANDOM_PASSWORD_BYTES).toString('base64url'), bcryptRounds);
    const revokedKeyIds = await withTransaction(getPool(), async (client) => {
        const now = new Date();
        const updated = await client.query(
            `UPDATE users SET password_hash = $1, tokens_valid_after = $2, updated_at = $2, email_verified_at = $2
             WHERE id = $3 AND email_verified_at IS NULL`,
            [passwordHash, now, userId],
        );
        if ((updated.rowCount || 0) === 0) return null;
        const keys = await client.query('DELETE FROM user_api_keys WHERE user_id = $1 RETURNING id', [userId]);
        return (keys.rows as Array<{ id: string }>).map((row) => row.id);
    });
    if (revokedKeyIds === null) return null;

    for (const keyId of revokedKeyIds) getLocalBridgeRegistry().disconnectByApiKey(keyId);
    emitUserAuthRevoked({ userId, reason: 'password_changed' });
    return { revokedApiKeys: revokedKeyIds.length };
}
