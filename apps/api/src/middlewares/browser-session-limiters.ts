/**
 * 공유 브라우저 넘겨받기 요청 제한 — 조작(입력)과 그 밖의 쓰기를 서로 다른 예산으로 센다.
 * 조작이 많아도 돌려주기가 막히지 않아야 한다: 막히면 사용자가 브라우저를 돌려줄 길이 없다.
 *
 * @module middlewares/browser-session-limiters
 */
import { RL_BROWSER_SESSION_INPUT, RL_BROWSER_SESSION_WRITE } from '../config/rate-limits';
import { createAdvancedRateLimiter } from './rate-limiters';

/** 입력 — 사용자·작업(주소에 작업 id 가 든다)마다. 사용자 전체 예산은 두지 않는다 */
export const browserSessionInputLimiter = createAdvancedRateLimiter({
    name: 'browser-session-input',
    windowMs: RL_BROWSER_SESSION_INPUT.windowMs,
    ipLimit: RL_BROWSER_SESSION_INPUT.limit,
    userLimit: Number.MAX_SAFE_INTEGER,
    message: '조작이 너무 빠릅니다. 잠시 후 다시 시도하세요.',
});

/** 넘겨받기·돌려주기 — 사용자마다. 조회(GET)와 입력은 세지 않는다 */
export const browserSessionWriteLimiter = createAdvancedRateLimiter({
    name: 'browser-session-write',
    windowMs: RL_BROWSER_SESSION_WRITE.windowMs,
    ipLimit: RL_BROWSER_SESSION_WRITE.limit,
    userLimit: RL_BROWSER_SESSION_WRITE.limit,
    message: '브라우저 넘겨받기 요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
});
