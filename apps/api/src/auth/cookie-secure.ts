/**
 * 쿠키 Secure 플래그 결정 — 인증 쿠키(auth-core)와 OAuth 시작 쿠키(controllers/auth-oauth-helpers)가 같은 규칙을 쓴다.
 *
 * @module auth/cookie-secure
 */
import type { Response } from 'express';
import { getConfig } from '../config/env';

/**
 * COOKIE_SECURE=true 를 기본으로 따르되, 로컬 개발(localhost/127.0.0.1, 평문 http)에서는
 * Secure 를 끈다 — 브라우저는 http 에서 Secure 쿠키를 저장·전송하지 않아 로컬 로그인이 깨지기
 * 때문. req.hostname 은 trust proxy 로 x-forwarded-host 를 반영하므로 외부 공개 도메인
 * (chat.example.com) 은 Secure 유지, 로컬만 완화된다. COOKIE_SECURE=false 면 항상 false.
 */
export function resolveCookieSecure(res: Response): boolean {
    if (!getConfig().cookieSecure) {
        return false;
    }
    const host = res.req?.hostname;
    return host !== 'localhost' && host !== '127.0.0.1';
}
