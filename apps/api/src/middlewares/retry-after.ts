import type { Request } from 'express';

/**
 * 남은 초 — express-rate-limit 이 요청에 남긴 창의 끝에서 구한다. 우리 리미터(rate-limiters)는 제 값을 갖고 있어 쓰지 않는다.
 * 창의 끝을 모르면 빈 값이다(없는 수를 지어 싣지 않는다).
 */
export function retryAfterOf(req: Request, now: number = Date.now()): { retryAfter?: number } {
    const resetTime = (req as Request & { rateLimit?: { resetTime?: unknown } }).rateLimit?.resetTime;
    return resetTime instanceof Date ? { retryAfter: Math.max(1, Math.ceil((resetTime.getTime() - now) / 1000)) } : {};
}
