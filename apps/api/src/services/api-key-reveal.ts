/**
 * 발급한 API 키 값 다시 확인 — 소유자가 재인증을 거쳤을 때만 원문을 내준다.
 *
 * 순서: 소유·상태 확인 → 재인증 → 복호화 → 감사 기록 → 반환. 감사 기록이 실패하면 값을 내주지 않는다
 * (누가 봤는지 남지 않는 확인을 만들지 않는다 — 키 CRUD 의 "기록 실패는 막지 않는다" 와 다르다).
 *
 * @module services/api-key-reveal
 */
import { getUnifiedDatabase } from '../data/models/unified-database';
import { hashApiKey } from '../auth/api-key-utils';
import { requireReauth } from '../auth/reauth';
import { decryptToken } from '../utils/token-crypto';
import { AppError } from '../utils/error-handler';
import { createLogger } from '../utils/logger';
import { getAuditService } from './AuditService';
import { isApiKeyExpired } from './api-key-secret';

const logger = createLogger('ApiKeyReveal');

export interface RevealApiKeyParams {
    keyId: string;
    userId: string;
    password?: string;
    /** 이 요청을 인증한 access 토큰 */
    token?: string;
    ipAddress?: string;
    userAgent?: string;
}

function notRevealable(): AppError {
    return new AppError('이 키는 다시 볼 수 없습니다. 재발급하면 볼 수 있습니다.', 409, true, 'KEY_NOT_REVEALABLE');
}

function decryptStored(keyId: string, encrypted: string): string | null {
    try {
        return decryptToken(encrypted);
    } catch {
        // 암호화 키가 바뀐 경우 등 — 원인 객체는 로그에 싣지 않는다.
        logger.warn(`API Key 복호화 실패: id=${keyId}`);
        return null;
    }
}

/** 키가 없으면 null, 그 밖의 거절은 AppError. */
export async function revealApiKey(params: RevealApiKeyParams): Promise<string | null> {
    const { keyId, userId } = params;
    const db = getUnifiedDatabase();

    const key = await db.getApiKeyById(keyId);
    if (!key) return null;
    if (key.user_id !== userId) throw new AppError('이 키에 접근할 권한이 없습니다.', 403, true, 'FORBIDDEN');
    if (!key.is_active) throw new AppError('비활성 키는 확인할 수 없습니다.', 409, true, 'KEY_INACTIVE');
    if (isApiKeyExpired(key.expires_at)) throw new AppError('만료된 키는 확인할 수 없습니다.', 409, true, 'KEY_EXPIRED');
    if (!key.has_encrypted_key) throw notRevealable();

    const { method } = await requireReauth({ userId, password: params.password, token: params.token });

    // 재인증하는 사이 비활성화·만료·재발급됐을 수 있어 같은 조건을 SQL 에 걸어 다시 읽는다.
    const secret = await db.getRevealableApiKeySecret(keyId, userId);
    if (!secret) throw notRevealable();
    const plainKey = decryptStored(keyId, secret.encrypted_key);
    // 지금 인증에 쓰이는 값인지 확인한다 — 이 칸을 모르는 옛 코드가 재발급했다면 암호문은 옛 키다.
    if (plainKey === null || hashApiKey(plainKey) !== secret.key_hash) throw notRevealable();

    await getAuditService().logAudit({
        action: 'api_key.reveal',
        userId,
        resourceType: 'api_key',
        resourceId: keyId,
        details: { method },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
    });
    return plainKey;
}
