/**
 * 메시지 첨부 이미지 받기(225 — `GET /api/chat/sessions/:sid/messages/:mid/images/:n`)의 레이트 리밋.
 *
 * 다시 연 대화의 썸네일이라 한 화면에서 수십 건이 한꺼번에 나간다. 채팅 리미터(`/api/chat`, RL_CHAT)가 세면 썸네일 묶음이
 * 채팅 전송 예산을 먹어 429 가 나므로, 채팅 리미터 앞에서 빼고(`skipMessageImageReads`, middlewares/setup) 전용 예산
 * (RL_MESSAGE_IMAGES, `messageImageLimiter` — routes/chat-message-images)으로 센다. API 키로 나누지 않는 까닭은 chat-read-limiter 와 같다.
 *
 * @module middlewares/message-image-limiter
 */
import type { Request, RequestHandler } from 'express';
import { createAdvancedRateLimiter } from './rate-limiters';
import { RL_MESSAGE_IMAGES } from '../config/rate-limits';
import { isStoredMessageImageUrl } from '../data/message-image-refs';

/** 메시지 첨부 이미지 받기 요청인가(GET·HEAD, 쿼리 제외 경로가 저장 이미지 경로) */
export function isMessageImageRead(req: Request): boolean {
    return (req.method === 'GET' || req.method === 'HEAD') && isStoredMessageImageUrl(req.originalUrl.split('?')[0]);
}

/** 메시지 첨부 이미지 받기 전용 리미터 */
export const messageImageLimiter = createAdvancedRateLimiter({
    name: 'message-images',
    windowMs: RL_MESSAGE_IMAGES.windowMs,
    ipLimit: RL_MESSAGE_IMAGES.ipLimit,
    userLimit: RL_MESSAGE_IMAGES.userLimit,
    apiKeyActor: false,
    message: '이미지 요청이 너무 많습니다.',
});

/** 다른 리미터 앞단 — 메시지 첨부 이미지 받기는 그 리미터를 건너뛴다(전용 리미터가 센다) */
export function skipMessageImageReads(limiter: RequestHandler): RequestHandler {
    return (req, res, next) => (isMessageImageRead(req) ? next() : limiter(req, res, next));
}
