/**
 * 채팅 읽기(`/api/chat/*` 의 GET·HEAD)의 레이트 리밋 — 전송과 따로 센다(RL_CHAT_READ).
 *
 * 대화 목록·폴더·메시지 조회가 채팅 리미터(RL_CHAT, 사용자당 1분 45회)를 함께 쓰면, 화면을 1분에 열다섯 쪽만 열어도
 * 채팅 전송이 429 로 막힌다. 쓰기(전송·이름 바꾸기·삭제·승인)는 종전대로 채팅 리미터가 센다.
 *
 * API 키로는 나누지 않는다 — 이 경로들은 API 키를 받지 않아(로그인 토큰·익명 대화 id 만) 키 헤더는 확인되지 않은 글자다. 형식만 맞춰 바꿔 보내면
 * 그때마다 새 예산을 받는다.
 *
 * @module middlewares/chat-read-limiter
 */
import type { RequestHandler } from 'express';
import { createAdvancedRateLimiter } from './rate-limiters';
import { RL_CHAT_READ } from '../config/rate-limits';

/** 채팅 읽기 전용 리미터 */
export const chatReadLimiter = createAdvancedRateLimiter({
    name: 'chat-read',
    windowMs: RL_CHAT_READ.windowMs,
    ipLimit: RL_CHAT_READ.ipLimit,
    userLimit: RL_CHAT_READ.userLimit,
    // 규칙이 없으면 경로마다의 몫이 ipLimit 로 떨어져, 로그인 사용자도 목록 한 경로에서는 userLimit 을 쓰지 못한다. 둘 중 큰 값이라 경로의 몫이 위 두 예산보다 먼저 막지 않는다(userLimit 을 ipLimit 보다 낮게 줘도)
    endpointRules: [{ path: /^/, limit: Math.max(RL_CHAT_READ.ipLimit, RL_CHAT_READ.userLimit) }],
    apiKeyActor: false,
    message: '대화 조회 요청이 너무 많습니다.',
});

/** 읽기는 전용 리미터로, 나머지는 받은 리미터로 센다 */
export function countChatReadsApart(limiter: RequestHandler): RequestHandler {
    return (req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? chatReadLimiter : limiter)(req, res, next);
}
