/**
 * 민감한 값을 내주기 전의 재인증 — 로그인된 세션만으로는 부족한 작업이 쓴다.
 *
 * 수단은 둘이다.
 *  ① 현재 비밀번호 — 보내면 이것으로만 판정한다.
 *  ② 방금 끝난 OAuth 로그인 — 이 요청의 access 토큰이 OAuth 콜백에서 직접 발급됐고(`oauth_at`) 창 안일 때.
 *     비밀번호가 있다고 확인되는 계정(hasKnownPassword)은 이 수단을 쓸 수 없다 — 늘 ①이다.
 *     users.last_login 은 쓰지 않는다 — 계정 단위 값이라 훔친 세션이 본인의 다른 기기 로그인에 얹혀 통과한다.
 *     refresh 로 갱신한 토큰에는 `oauth_at` 이 없어 오래된 세션은 통과하지 못한다.
 *
 * @module auth/reauth
 */
import { verifyToken } from './auth-core';
import { hasKnownPassword, verifyUserPassword } from '../data/user-password-check';
import { REAUTH } from '../config/rate-limits';
import { STORAGE_POLICY } from '../config/security';
import { getKeyValueStore } from '../storage';
import { AppError } from '../utils/error-handler';

export type ReauthMethod = 'password' | 'recent_oauth_login';

const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY = 429;

/**
 * 비밀번호 시도 1회를 비교 **전에** 센다 — 비교 뒤에 세면 동시에 보낸 시도가 모두 한도 아래로 읽힌다.
 * 성공하면 지운다. 창은 첫 시도부터 고정이라, 막힌 동안의 시도가 창을 늘리지 않는다.
 */
async function reservePasswordAttempt(userId: string): Promise<string> {
    const store = getKeyValueStore();
    const key = `${STORAGE_POLICY.KEY_PREFIX}reauth-fail:${userId}`;
    const attempts = await store.incr(key);
    if (attempts === 1) await store.expire(key, REAUTH.FAILURE_WINDOW_MS);
    if (attempts > REAUTH.MAX_FAILURES) {
        throw new AppError('비밀번호 확인에 여러 번 실패했습니다. 잠시 후 다시 시도하세요.', HTTP_TOO_MANY, true, 'REAUTH_LOCKED');
    }
    return key;
}

async function hasRecentOAuthLogin(userId: string, token: string | undefined): Promise<boolean> {
    if (!token) return false;
    const payload = await verifyToken(token);
    if (!payload || String(payload.userId) !== userId || typeof payload.oauth_at !== 'number') return false;
    const ageMs = Date.now() - payload.oauth_at * 1000;
    return ageMs <= REAUTH.OAUTH_LOGIN_WINDOW_MS;
}

/** 재인증을 통과하면 쓴 수단을, 아니면 AppError(403 REAUTH_REQUIRED·PASSWORD_REQUIRED·REAUTH_FAILED / 429 REAUTH_LOCKED)를 던진다. */
export async function requireReauth(params: { userId: string; password?: string; token?: string }): Promise<ReauthMethod> {
    const { userId, password, token } = params;
    if (password) {
        const attemptKey = await reservePasswordAttempt(userId);
        // 401 이 아니라 403 — 웹 클라이언트는 401 이면 토큰을 갱신하고 같은 요청을 다시 보내 시도를 두 번 쓴다.
        if (!(await verifyUserPassword(userId, password))) {
            throw new AppError('비밀번호가 올바르지 않습니다.', HTTP_FORBIDDEN, true, 'REAUTH_FAILED');
        }
        await getKeyValueStore().del(attemptKey);
        return 'password';
    }
    if (await hasKnownPassword(userId)) {
        throw new AppError('비밀번호를 입력하세요.', HTTP_FORBIDDEN, true, 'PASSWORD_REQUIRED');
    }
    if (await hasRecentOAuthLogin(userId, token)) return 'recent_oauth_login';
    throw new AppError('본인 확인이 필요합니다. 비밀번호를 입력하거나 소셜 로그인으로 다시 로그인하세요.', HTTP_FORBIDDEN, true, 'REAUTH_REQUIRED');
}
