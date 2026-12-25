/**
 * 로그인 확인(GET /api/auth/me)의 레이트 리밋 — 다른 인증 요청과 따로 센다(RL_AUTH_ME).
 *
 * 화면을 열 때마다 나가는 요청이다. 액세스 토큰(15분)이 만료된 채 돌아온 사람을 주소로 세면 같은 공유기 뒤의 손님들과 한 몫을 다퉈, 로그인한
 * 사람이 429 를 받고 손님으로 보인다. 그래서 서명이 맞는 refresh 쿠키가 있으면 그 사용자로 센다.
 *
 * 로그인·가입(authLimiter)에는 쓰지 않는다 — 계정을 여럿 가진 사람이 쿠키를 바꿔 가며 시도 횟수를 늘릴 수 있다.
 *
 * @module middlewares/auth-me-limiter
 */
import type { RequestHandler } from 'express';
import { RL_AUTH_ME } from '../config/rate-limits';
import { createAdvancedRateLimiter, resolveLimiterIdentity } from './rate-limiters';
import { resolveRefreshIdentity } from './refresh-limiter';

const authMeLimiter = createAdvancedRateLimiter({
    name: 'auth-me',
    windowMs: RL_AUTH_ME.windowMs,
    ipLimit: RL_AUTH_ME.ipLimit,
    userLimit: RL_AUTH_ME.userLimit,
    // 경로가 하나라 경로의 몫이 위 두 예산보다 먼저 막지 않게 한다
    endpointRules: [{ path: /^/, limit: Math.max(RL_AUTH_ME.ipLimit, RL_AUTH_ME.userLimit) }],
    apiKeyActor: false,
    message: '로그인 확인 요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
}, async (req) => await resolveLimiterIdentity(req) ?? await resolveRefreshIdentity(req));

/** `/api/auth` 아래에서 본 경로 — Express 라우터처럼 대소문자와 끝 빗금을 가리지 않는다 */
const ME_PATH = /^\/me\/?$/i;

/** 로그인 확인은 전용 리미터로, 나머지는 받은 리미터로 센다 */
export function countAuthMeApart(limiter: RequestHandler): RequestHandler {
    return (req, res, next) => (req.method === 'GET' && ME_PATH.test(req.path) ? authMeLimiter : limiter)(req, res, next);
}
