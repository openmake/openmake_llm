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
import { verifyToken } from './index';
import { hasKnownPassword, verifyUserPassword } from '../data/user-password-check';
import { REAUTH } from '../config/rate-limits';
import { STORAGE_POLICY } from '../config/security';
import { getKeyValueStore } from '../storage';
import { AppError } from '../utils/error-handler';

export type ReauthMethod = 'password' | 'recent_oauth_login';

export interface Reauth {
    method: ReauthMethod;
    /** 확인이 유효한 기준 시각 — 계정의 토큰 무효화 시각(tokens_valid_after)이 이보다 뒤면 그 사이 끊긴 것이라 이 확인으로 저장하지 않는다 */
    verifiedAt: Date;
}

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

/** 본인 확인을 다시 받아야 한다는 거절 — 확인한 뒤 저장하기 전에 세션이 끊긴 경우에도 쓴다 */
export function reauthRequired(): AppError {
    return new AppError('본인 확인이 필요합니다. 비밀번호를 입력하거나 소셜 로그인으로 다시 로그인하세요.', HTTP_FORBIDDEN, true, 'REAUTH_REQUIRED');
}

/** 창 안의 OAuth 로그인이면 그 토큰이 유효한 마지막 시각(발급한 초의 끝, 지금을 넘지 않는다), 아니면 null. 초 단위 비교는 token-invalidation 과 같다. */
async function recentOAuthLogin(userId: string, token: string | undefined): Promise<Date | null> {
    if (!token) return null;
    const payload = await verifyToken(token);
    if (!payload || String(payload.userId) !== userId || typeof payload.oauth_at !== 'number' || payload.iat === undefined) return null;
    const ageMs = Date.now() - payload.oauth_at * 1000;
    return ageMs <= REAUTH.OAUTH_LOGIN_WINDOW_MS ? new Date(Math.min(Date.now(), payload.iat * 1000 + 999)) : null;
}

/** 재인증을 통과하면 쓴 수단과 기준 시각을, 아니면 AppError(403 REAUTH_REQUIRED·PASSWORD_REQUIRED·REAUTH_FAILED / 429 REAUTH_LOCKED)를 던진다. */
export async function requireReauth(params: { userId: string; password?: string; token?: string }): Promise<Reauth> {
    const { userId, password, token } = params;
    if (password) {
        const verifiedAt = new Date();
        const attemptKey = await reservePasswordAttempt(userId);
        // 401 이 아니라 403 — 웹 클라이언트는 401 이면 토큰을 갱신하고 같은 요청을 다시 보내 시도를 두 번 쓴다.
        if (!(await verifyUserPassword(userId, password))) {
            throw new AppError('비밀번호가 올바르지 않습니다.', HTTP_FORBIDDEN, true, 'REAUTH_FAILED');
        }
        await getKeyValueStore().del(attemptKey);
        return { method: 'password', verifiedAt };
    }
    if (await hasKnownPassword(userId)) {
        throw new AppError('비밀번호를 입력하세요.', HTTP_FORBIDDEN, true, 'PASSWORD_REQUIRED');
    }
    const verifiedAt = await recentOAuthLogin(userId, token);
    if (verifiedAt) return { method: 'recent_oauth_login', verifiedAt };
    throw reauthRequired();
}

/** 이 세션이 지금 쓸 수 있는 수단 — 화면이 보일 칸을 고르는 데만 쓴다. 허용 판정은 늘 requireReauth 가 한다. */
export async function getReauthOptions(params: { userId: string; token?: string }): Promise<{ passwordRequired: boolean; recentOAuthLogin: boolean }> {
    if (await hasKnownPassword(params.userId)) return { passwordRequired: true, recentOAuthLogin: false };
    return { passwordRequired: false, recentOAuthLogin: (await recentOAuthLogin(params.userId, params.token)) !== null };
}
