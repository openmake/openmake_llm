/**
 * RSI 레이트 리미터 (증거 올리기·지침 받기, 관리자의 비평) — rate-limiters.ts 가 파일 크기 한도에 닿아 따로 둔다.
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

/** 비평 모델을 부르는 관리자 동작 — 한 사람이 되풀이해 눌러 모델과 하루 예산을 독차지하지 않게 */
export const rsiCritiqueLimiter = createAdvancedRateLimiter({
    name: 'rsi-critique',
    windowMs: RL_RSI.windowMs,
    ipLimit: RL_RSI.critiqueLimit * 2,
    userLimit: RL_RSI.critiqueLimit,
    message: '비평을 너무 자주 돌렸습니다. 잠시 후 다시 시도하세요.',
});
