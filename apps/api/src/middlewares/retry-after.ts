import type { Response } from 'express';

/** 남은 초 — 리미터가 막기 직전에 단 `Retry-After` 를 읽는다. 본문과 헤더가 다른 수를 말하지 않는다. 헤더가 없으면 빈 값이다(없는 수를 지어 싣지 않는다) */
export function retryAfterOf(res: Pick<Response, 'getHeader'>): { retryAfter?: number } {
    const header = res.getHeader('Retry-After');
    const seconds = header === undefined || header === '' ? NaN : Number(header);
    return Number.isFinite(seconds) ? { retryAfter: seconds } : {};
}
