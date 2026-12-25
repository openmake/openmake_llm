/**
 * 익명 대화 이어받기(`POST /api/chat/sessions/claim`)의 레이트 리밋 — 전송과 따로 센다(RL_SESSION_CLAIM).
 *
 * 웹은 로그인한 화면을 불러올 때마다 이것을 한 번 부른다. 채팅 리미터(RL_CHAT)와 함께 세면 화면을 잇달아 새로 불러오기만 해도 429 가 나고,
 * 그만큼 전송 예산도 준다. 남의 익명 대화 id 를 대입해 보는 것을 막는 한도는 그대로 둔다(utils/anon-session-id).
 *
 * API 키로는 나누지 않는다 — 로그인 토큰만 받는 경로라 키 헤더는 확인되지 않은 글자다.
 *
 * @module middlewares/session-claim-limiter
 */
import type { RequestHandler } from 'express';
import { createAdvancedRateLimiter } from './rate-limiters';
import { RL_SESSION_CLAIM } from '../config/rate-limits';

const sessionClaimLimiter = createAdvancedRateLimiter({
    name: 'session-claim',
    windowMs: RL_SESSION_CLAIM.windowMs,
    ipLimit: RL_SESSION_CLAIM.ipLimit,
    userLimit: RL_SESSION_CLAIM.userLimit,
    // 경로가 하나라 경로의 몫을 액터 예산과 같게 둔다(규칙이 없으면 ipLimit 로 떨어진다). 익명은 위 ipLimit 이 먼저 막는다
    endpointRules: [{ path: /^/, limit: RL_SESSION_CLAIM.userLimit }],
    apiKeyActor: false,
    message: '이전 대화 이어받기 요청이 너무 많습니다.',
});

/** `/api/chat` 아래에서 본 경로 — Express 라우터처럼 대소문자와 끝 빗금을 가리지 않는다 */
const CLAIM_PATH = /^\/sessions\/claim\/?$/i;

/** 이어받기는 전용 리미터로, 나머지는 받은 리미터로 센다 */
export function countSessionClaimsApart(limiter: RequestHandler): RequestHandler {
    return (req, res, next) => (req.method === 'POST' && CLAIM_PATH.test(req.path) ? sessionClaimLimiter : limiter)(req, res, next);
}
