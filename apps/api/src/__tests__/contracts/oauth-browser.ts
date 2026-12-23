/**
 * 시험용 브라우저 — OAuth 시작(generateSecureState)이 심은 쿠키를 물고 있다가 콜백에 싣는다.
 * state 는 시작한 브라우저의 쿠키와 짝이라(보안 점검 A1-2), 헬퍼를 직접 부르는 시험도 이 짝이 필요하다.
 */
import type { Request, Response } from 'express';

export function fakeBrowser() {
    const jar = new Map<string, string>();
    const res = {
        cookie: (name: string, value: string) => { jar.set(name, value); },
        clearCookie: (name: string) => { jar.delete(name); },
        req: { hostname: 'localhost' },
    } as unknown as Response;
    return {
        res,
        /** 지금 가진 쿠키를 실은 요청 */
        req: () => ({ cookies: Object.fromEntries(jar) }) as unknown as Request,
        /** supertest 의 `.set('Cookie', …)` 값 */
        cookieHeader: () => [...jar].map(([name, value]) => `${name}=${value}`),
    };
}
