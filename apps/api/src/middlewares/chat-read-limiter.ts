/**
 * 채팅 읽기(`/api/chat/*` 의 GET·HEAD)의 레이트 리밋 — 전송과 따로 센다(RL_CHAT_READ).
 *
 * 대화 목록·폴더·메시지 조회가 채팅 리미터(RL_CHAT, 사용자당 1분 45회)를 함께 쓰면, 화면을 1분에 열다섯 쪽만 열어도
 * 채팅 전송이 429 로 막힌다. 쓰기(전송·이름 바꾸기·삭제·승인)는 종전대로 채팅 리미터가 센다.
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
    message: '대화 조회 요청이 너무 많습니다.',
});

/** 읽기는 전용 리미터로, 나머지는 받은 리미터로 센다 */
export function countChatReadsApart(limiter: RequestHandler): RequestHandler {
    return (req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? chatReadLimiter : limiter)(req, res, next);
}
