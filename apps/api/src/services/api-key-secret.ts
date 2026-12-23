/**
 * API 키 원문의 저장 형태와 "다시 볼 수 있는가" 판정 — 발급·목록(ApiKeyService)과 확인(api-key-reveal)이 함께 쓴다.
 *
 * @module services/api-key-secret
 */
import type { UserApiKey } from '../data/models/unified-database.types';
import { encryptToken } from '../utils/token-crypto';

/**
 * 저장할 암호문. 암호화 키가 없는 개발 환경에서 encryptToken 은 원문을 그대로 돌려준다 —
 * 그때는 NULL(다시 볼 수 없는 키)로 둔다. 원문은 어떤 환경에서도 저장하지 않는다.
 */
export function encryptApiKeyForStorage(plainKey: string): string | null {
    const encrypted = encryptToken(plainKey);
    return encrypted === plainKey ? null : encrypted;
}

/** PURE: 만료 시각이 지났는가 */
export function isApiKeyExpired(expiresAt: string | null | undefined, now = Date.now()): boolean {
    return !!expiresAt && new Date(expiresAt).getTime() <= now;
}

/** PURE: 지금 값을 다시 볼 수 있는 키인가 — 목록 표시용. 확인 API 는 따로 다시 판정한다. */
export function isApiKeyRevealable(key: UserApiKey): boolean {
    return !!key.has_encrypted_key && key.is_active && !isApiKeyExpired(key.expires_at);
}
