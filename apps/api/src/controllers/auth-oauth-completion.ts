/**
 * OAuth 로그인의 마무리 — 제공자가 확인한 신원으로 로그인시키고, 로그인을 시작한 곳(웹·iOS 앱·웹 SSO)으로 돌려보낸다.
 *
 * 처음 온 신원은 계정을 만들지 않고 가입 확인 화면(/register/social)으로 보낸다. 콜백과 확인 화면의 요청이 같은 마무리를 쓴다.
 *
 * @module controllers/auth-oauth-completion
 */
import type { Request, Response } from 'express';
import { generateRefreshToken, setRefreshTokenCookie, setTokenCookie } from '../auth';
import type { OAuthProvider } from '../data/oauth-identities';
import type { PublicUser } from '../data/user-manager';
import { getAuthService } from '../services/AuthService';
import { auditLoginSucceeded } from './auth-login-audit';
import { mobileExchangeUrl, sendOAuthSuccessRedirect, ssoExchangeUrl } from './auth-oauth-helpers';
import type { OAuthIdentity } from './auth-oauth-identity';
import { holdOAuthSignup, signupPage } from './auth-oauth-signup-ticket';

/**
 * 로그인을 마치고 갈 곳. 웹 SSO(bench 등)와 앱은 쿠키 대신 일회성 exchange code 를 실은 주소로 가고, 웹은 쿠키를 심고 앱 화면으로 간다.
 * @returns 등록이 사라진 SSO 클라이언트면 null
 */
export async function completeOAuthLogin(
    req: Request, res: Response, provider: OAuthProvider, client: string | null, login: { user: PublicUser; token: string },
): Promise<string | null> {
    const userId = String(login.user.id);
    if (client?.startsWith('sso:')) return ssoExchangeUrl(userId, client.slice(4), provider);
    if (client) return mobileExchangeUrl(userId, provider);
    setTokenCookie(res, login.token);
    setRefreshTokenCookie(res, generateRefreshToken(login.user));
    auditLoginSucceeded(req, login.user, { method: 'oauth', provider });
    return '/?auth=callback';
}

/** 콜백의 끝 — 아는 신원은 로그인시키고, 처음 온 신원은 가입 확인 화면으로 보낸다 */
export async function finishOAuthCallback(
    req: Request, res: Response, provider: OAuthProvider, client: string | null, identity: OAuthIdentity,
): Promise<void> {
    const result = await getAuthService().findOrCreateOAuthUser(identity.email, provider, identity.subject);
    if (result.needsSignup) {
        await holdOAuthSignup(res, { ...identity, provider, client });
        sendOAuthSuccessRedirect(res, signupPage(client));
        return;
    }
    if (!result.success || !result.token || !result.user) throw new Error(result.error || '인증 실패');

    const next = await completeOAuthLogin(req, res, provider, client, { user: result.user, token: result.token });
    if (next === null) res.status(400).type('text').send('unknown sso client');
    else if (client) res.redirect(next);
    else sendOAuthSuccessRedirect(res, next);
}
