/**
 * 소셜 첫 가입의 표 — 제공자가 확인한 신원을 가입 확인 화면이 끝날 때까지 맡아 둔다.
 *
 * 화면이 보내는 것은 생년월일과 동의뿐이고, 이메일과 사용자 번호는 여기 맡긴 값만 쓴다. 표는 콜백을 받은 브라우저의 HttpOnly 쿠키에만
 * 있고 저장소에는 해시로 찾는다 — 저장소를 읽은 사람이 남의 가입을 이어서 할 수 없다.
 *
 * @module controllers/auth-oauth-signup-ticket
 */
import type { Request, Response } from 'express';
import * as crypto from 'crypto';
import { resolveCookieSecure } from '../auth/cookie-secure';
import { OAUTH_SIGNUP } from '../config/security';
import type { OAuthProvider } from '../data/oauth-identities';
import { getKeyValueStore } from '../storage';
import type { OAuthIdentity } from './auth-oauth-identity';

/** 가입 확인 화면(apps/web/app/register/social). 웹이 아닌 곳에서 시작했으면 적어 둔다 — 로그인으로 돌아갈 때 이어진다 */
export const signupPage = (client: string | null): string => `/register/social${client ? `?client=${encodeURIComponent(client.replace(/^sso:/, ''))}` : ''}`;

export interface PendingOAuthSignup extends OAuthIdentity {
    /** 화면이 읽고 낼 때 되돌려 보내는 번호 — 쿠키는 브라우저에 하나라 다른 창의 가입으로 바뀔 수 있다 */
    id: string;
    provider: OAuthProvider;
    /** 로그인을 시작한 곳 — 웹이면 null, 앱은 'ios', 웹 SSO 는 'sso:<id>' */
    client: string | null;
}

const cookieOptions = (res: Response) => ({ httpOnly: true, secure: resolveCookieSecure(res), sameSite: 'lax' as const, path: OAUTH_SIGNUP.COOKIE_PATH });

function storeKey(req: Request): string | null {
    const ticket: unknown = req.cookies?.[OAUTH_SIGNUP.COOKIE_NAME];
    return typeof ticket === 'string' && ticket ? keyOf(ticket) : null;
}

const keyOf = (ticket: string): string => OAUTH_SIGNUP.KEY_PREFIX + crypto.createHash('sha256').update(ticket).digest('hex');

export async function holdOAuthSignup(res: Response, pending: Omit<PendingOAuthSignup, 'id'>): Promise<void> {
    const ticket = crypto.randomBytes(OAUTH_SIGNUP.TICKET_BYTES).toString('base64url');
    await getKeyValueStore().set(keyOf(ticket), { ...pending, id: crypto.randomUUID() }, OAUTH_SIGNUP.TTL_MS);
    res.cookie(OAUTH_SIGNUP.COOKIE_NAME, ticket, { ...cookieOptions(res), maxAge: OAUTH_SIGNUP.TTL_MS });
}

/** @returns 표가 없거나 만료됐거나 이미 썼으면 null */
export async function readOAuthSignup(req: Request): Promise<PendingOAuthSignup | null> {
    const key = storeKey(req);
    return key ? (await getKeyValueStore().get<PendingOAuthSignup>(key)) ?? null : null;
}

const claimOf = (key: string): string => `${key}:claim`;

/** 표를 이 요청이 맡는다 — 같은 표로 동시에 온 요청은 하나만 통과한다. @returns 다른 요청이 맡았으면 false */
export async function claimOAuthSignup(req: Request): Promise<boolean> {
    const key = storeKey(req);
    if (!key) return false;
    if ((await getKeyValueStore().incr(claimOf(key))) !== 1) return false;
    try {
        await getKeyValueStore().expire(claimOf(key), OAUTH_SIGNUP.TTL_MS);
    } catch (e) {
        await releaseOAuthSignup(req); // 만료 없이 남으면 다시 낼 수 없다
        throw e;
    }
    return true;
}

/** 가입하지 못했다 — 고쳐서 다시 낼 수 있게 놓는다 */
export async function releaseOAuthSignup(req: Request): Promise<void> {
    const key = storeKey(req);
    if (key) await getKeyValueStore().del(claimOf(key));
}

/** 가입을 마쳤다 — 표를 버린다. 쿠키는 만료되게 둔다: 그 사이 다른 창이 받은 새 표의 쿠키를 지울 수 있다 */
export async function dropOAuthSignup(req: Request): Promise<void> {
    const key = storeKey(req);
    if (key) await getKeyValueStore().del(key);
}
