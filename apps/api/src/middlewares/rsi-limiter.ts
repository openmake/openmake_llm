/**
 * RSI 클라이언트 레이트 리미터 (증거 올리기·지침 받기) — rate-limiters.ts 가 파일 크기 한도에 닿아 따로 둔다.
 *
 * @module middlewares/rsi-limiter
 */
import { RL_RSI } from '../config/rate-limits';
import { createAdvancedRateLimiter } from './rate-limiters';

export const rsiLimiter = createAdvancedRateLimiter({
    name: 'rsi',
    windowMs: RL_RSI.windowMs,
    ipLimit: RL_RSI.ipLimit,
    userLimit: RL_RSI.userLimit,
    endpointRules: [
        { path: /^POST:\/api\/rsi\/evidence\/?$/i, limit: RL_RSI.evidenceLimit },
    ],
    message: 'RSI 요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
});
