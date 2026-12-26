/**
 * 소셜 첫 가입 확인 — 처음 온 신원은 나이와 약관 동의를 받은 뒤에만 계정이 된다.
 *
 *   GET  /api/auth/oauth/signup — 어느 계정으로 가입하는지
 *   POST /api/auth/oauth/signup — 생년월일과 동의를 받아 가입과 로그인을 마친다. 응답의 `next` 로 이동한다
 *
 * @module controllers/auth-oauth-signup
 */
import { Router, type Request, type Response } from 'express';
import { authLimiter } from '../middlewares/rate-limiters';
import { validate } from '../middlewares/validation';
import { oauthSignupSchema, type OAuthSignupInput } from '../schemas/auth.schema';
import { getAuthService } from '../services/AuthService';
import { badRequest, conflict, internalError, notFound, success } from '../utils/api-response';
import { createLogger } from '../utils/logger';
import { completeOAuthLogin } from './auth-oauth-completion';
import { isKakaoIsolatedEmail, loginErrorCode } from './auth-oauth-identity';
import { claimOAuthSignup, dropOAuthSignup, readOAuthSignup, releaseOAuthSignup } from './auth-oauth-signup-ticket';

const log = createLogger('OAuthSignup');

async function show(req: Request, res: Response): Promise<void> {
    try {
        const pending = await readOAuthSignup(req);
        if (!pending) {
            res.status(404).json(notFound('진행 중인 소셜 가입'));
            return;
        }
        // 회원번호로 만든 주소는 사용자가 모르는 값이라 보이지 않는다
        res.json(success({ id: pending.id, provider: pending.provider, email: isKakaoIsolatedEmail(pending.email) ? null : pending.email }));
    } catch (e) {
        log.error('[OAuth 가입] 조회 오류:', e);
        res.status(500).json(internalError('소셜 가입 정보를 읽지 못했습니다'));
    }
}

async function complete(req: Request, res: Response): Promise<void> {
    let claimed = false;
    try {
        const pending = await readOAuthSignup(req);
        const { id, birthDate, consentLocale } = req.body as OAuthSignupInput;
        claimed = pending?.id === id && await claimOAuthSignup(req);
        if (!pending || !claimed) {
            res.status(404).json(notFound('진행 중인 소셜 가입'));
            return;
        }
        const result = await getAuthService().findOrCreateOAuthUser(pending.email, pending.provider, pending.subject, {
            birthDate, consentLocale, consentIp: req.ip, consentUserAgent: req.headers['user-agent'],
        });
        if (!result.success || !result.token || !result.user) {
            // 표는 남긴다 — 잘못 적은 날짜를 고쳐 다시 낼 수 있다
            await releaseOAuthSignup(req);
            res.status(400).json(badRequest(result.error || '가입을 마치지 못했습니다', result.errorDetails));
            return;
        }
        await dropOAuthSignup(req);
        claimed = false;
        const next = await completeOAuthLogin(req, res, pending.provider, pending.client, { user: result.user, token: result.token });
        if (next === null) res.status(400).json(badRequest('알 수 없는 SSO 클라이언트입니다'));
        else res.json(success({ next }));
    } catch (e) {
        log.error('[OAuth 가입] 오류:', e);
        if (claimed) await releaseOAuthSignup(req).catch((err) => log.warn('[OAuth 가입] 표를 놓지 못함:', err));
        if (loginErrorCode(e) === 'account_conflict') res.status(409).json(conflict('이 이메일의 계정에 같은 제공자의 다른 로그인이 연결돼 있습니다'));
        else res.status(500).json(internalError('가입 처리 중 오류가 발생했습니다'));
    }
}

/** 표를 담은 쿠키의 경로(OAUTH_SIGNUP.COOKIE_PATH)와 같은 주소여야 한다 */
export function mountOAuthSignup(router: Router): void {
    router.get('/oauth/signup', (req, res) => void show(req, res));
    router.post('/oauth/signup', authLimiter, validate(oauthSignupSchema), (req, res) => void complete(req, res));
}
