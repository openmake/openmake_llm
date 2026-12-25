/**
 * 토큰 갱신(POST /api/auth/refresh) 레이트 리미터(보안 점검 H-1) — 라우트에 건다(controllers/auth.controller.ts).
 *
 * @module middlewares/refresh-limiter
 */
import type { Request } from 'express';
import { verifySignatureIgnoringExpiry } from '../auth/auth-core';
import { RL_AUTH_REFRESH } from '../config/rate-limits';
import { AUTH_COOKIES } from '../config/security';
import { createAdvancedRateLimiter, getRequestIP } from './rate-limiters';

/**
 * 갱신 요청의 액터(로그인 확인도 쓴다 — auth-me-limiter) — access 토큰이 만료된 뒤에 오므로 서명이 맞는 refresh 토큰의 사용자로 센다(만료·폐기 여부는 라우트가 본다).
 * 주소를 함께 넣는다 — 사용자만으로 세면 이미 폐기된 토큰을 쥔 사람이 그 사용자의 예산을 다 써서 갱신을 막을 수 있다.
 */
export async function resolveRefreshIdentity(req: Request): Promise<{ userId: string; role: string } | null> {
    const token: unknown = req.body?.refreshToken ?? req.cookies?.[AUTH_COOKIES.REFRESH];
    const claims = typeof token === 'string' ? verifySignatureIgnoringExpiry(token) : null;
    if (claims?.type !== 'refresh' || claims.userId === undefined) return null;
    return { userId: `${claims.userId}@${getRequestIP(req)}`, role: 'user' };
}

export const refreshLimiter = createAdvancedRateLimiter({
    name: 'auth-refresh',
    windowMs: RL_AUTH_REFRESH.windowMs,
    ipLimit: RL_AUTH_REFRESH.ipLimit,
    userLimit: RL_AUTH_REFRESH.userLimit,
    apiKeyActor: false,
    message: '토큰 갱신 요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
}, resolveRefreshIdentity);
