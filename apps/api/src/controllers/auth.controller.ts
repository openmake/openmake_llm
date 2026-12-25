/**
 * ============================================================
 * Auth Controller
 * ============================================================
 * 인증 관련 API 라우트 (로컬 인증)
 *
 * OAuth 관련 핸들러는 auth-oauth.controller.ts로 분리되었습니다.
 */

import { Request, Response, Router } from 'express';
import type { ApiErrorReason } from '@openmake/shared-types';
import { getAuthService } from '../services/AuthService';
import { getUserManager } from '../data/user-manager';
import { requireAuth, optionalAuth, extractToken, blacklistToken, verifySignatureIgnoringExpiry, setTokenCookie, clearTokenCookie, setRefreshTokenCookie, generateRefreshToken, generateToken, verifyRefreshToken, removeSessionFromMap } from '../auth';
import jwt from 'jsonwebtoken';
import { isIssuedBeforeInvalidation, tokenIssueTime } from '../auth/token-invalidation';
import { getReauthOptions } from '../auth/reauth';
import { activeOrgFor } from '../services/org/membership-cache';
import { createLogger } from '../utils/logger';
import { success, badRequest, unauthorized, conflict, internalError } from '../utils/api-response';
import { AppError } from '../utils/error-handler';
import { getConfig } from '../config/env';
import { AUTH_COOKIES } from '../config/security';
import { validate } from '../middlewares/validation';
import { refreshLimiter } from '../middlewares/refresh-limiter';
import { loginSchema, registerSchema, changePasswordSchema } from '../schemas';
import { createAuthOAuthController } from './auth-oauth.controller';
import { createAuthIdentitiesController } from './auth-identities.controller';
import { auditLoginSucceeded } from './auth-login-audit';

// OAuth cleanup 재수출 (server.ts에서 import하는 경로 유지)
export { stopOAuthCleanup } from './auth-oauth.controller';

const log = createLogger('AuthController');

/** 비밀번호 변경에서 본인 확인이 안 된 까닭 — 401 로 답한다(나머지는 400) */
const CURRENT_PASSWORD_REASONS: ReadonlySet<ApiErrorReason | undefined> = new Set<ApiErrorReason>(['CURRENT_PASSWORD_INCORRECT', 'PASSWORDS_REQUIRED']);

/**
 * 인증 관련 API 컨트롤러
 *
 * @class AuthController
 * @description
 * - 기본 인증 (register, login, logout)
 * - 비밀번호 변경
 * - 사용자 정보 조회
 * - 토큰 갱신
 *
 * OAuth 인증은 AuthOAuthController (auth-oauth.controller.ts)에서 처리합니다.
 */
class AuthController {
    /** Express 라우터 인스턴스 */
    private router: Router;

    /**
     * AuthController 인스턴스를 생성합니다.
     * @param serverPort - 서버 포트 번호 (OAuth 컨트롤러에 전달, 기본값: .env PORT)
     */
    constructor(serverPort: number = getConfig().port) {
        this.router = Router();
        this.setupRoutes(serverPort);
    }

    private setupRoutes(serverPort: number): void {
        // ===== 기본 인증 API =====
        this.router.post('/register', validate(registerSchema), this.register.bind(this));
        this.router.post('/login', validate(loginSchema), this.login.bind(this));
        // 보안 점검 A6 — access 토큰이 만료·무효여도 refresh 토큰 폐기와 쿠키 정리는 해야 한다
        this.router.post('/logout', optionalAuth, this.logout.bind(this));
        this.router.get('/me', optionalAuth, this.getCurrentUser.bind(this));
        this.router.get('/password', requireAuth, this.getPasswordOptions.bind(this));
        this.router.put('/password', requireAuth, validate(changePasswordSchema), this.changePassword.bind(this));

        // ===== 연결된 로그인 (auth-identities.controller.ts) =====
        this.router.use('/identities', createAuthIdentitiesController());

        // ===== Token Refresh =====
        this.router.post('/refresh', refreshLimiter, this.refresh.bind(this));

        // ===== OAuth API (auth-oauth.controller.ts에서 분리된 라우트) =====
        this.router.use('/', createAuthOAuthController(serverPort));
    }

    /**
     * POST /api/auth/register - 회원가입
     * #24 연동: 표준 API 응답 형식
     */
    private async register(req: Request, res: Response): Promise<void> {
        try {
            const authService = getAuthService();
            // GDPR Phase A Fix 4 — req.body 의 consent 필드 + IP/UA 캡처 후 service 에 전달.
            // zod registerSchema 가 agreedToTerms/agreedToPrivacy 의 literal(true) 검증 (router 단계),
            // controller 는 IP/UA 만 추가 주입.
            const result = await authService.register({
                ...req.body,
                consentIp: req.ip,
                consentUserAgent: req.headers['user-agent'],
            });

            if (!result.success) {
                const isConflict = result.errorDetails?.reason === 'EMAIL_ALREADY_REGISTERED';
                res.status(isConflict ? 409 : 400).json(
                    isConflict
                        ? conflict(result.error || '이미 등록된 사용자입니다', result.errorDetails)
                        : badRequest(result.error || '회원가입 요청이 올바르지 않습니다', result.errorDetails)
                );
                return;
            }

            // GDPR follow-up — user.register audit
            void (async () => {
                try {
                    const { getAuditService } = await import('../services/AuditService');
                    await getAuditService().logAudit({
                        action: 'user.register',
                        userId: result.user?.id,
                        resourceType: 'user',
                        resourceId: result.user?.id,
                        details: {
                            email: result.user?.email,
                            pendingGuardianConsent: result.pendingGuardianConsent || false,
                        },
                        ipAddress: req.ip,
                        userAgent: req.headers['user-agent'],
                        // 신규 가입자 본인 = actor (admin 아님)
                        actor: { email: result.user?.email, role: result.user?.role },
                    });
                } catch (e) { log.warn('[audit] user.register 기록 실패:', e); }
            })();
            res.json(success(result));
        } catch (error) {
            log.error('[Register] 오류:', error);
            res.status(500).json(internalError('회원가입 처리 중 오류가 발생했습니다'));
        }
    }

    /**
     * POST /api/auth/login - 로그인
     * #24 연동: 표준 API 응답 형식
     */
    private async login(req: Request, res: Response): Promise<void> {
        try {
            const authService = getAuthService();
            const result = await authService.login(req.body);

            if (!result.success) {
                // GDPR follow-up — login.failed audit + brute-force 감지. 잠긴 계정은 login.locked(W3 S7) —
                // 응답은 아래 같은 401·같은 문구라 감사에서만 구분된다.
                void (async () => {
                    try {
                        const { getAuditService } = await import('../services/AuditService');
                        await getAuditService().logAudit({
                            action: result.locked ? 'login.locked' : 'login.failed',
                            resourceType: 'auth',
                            details: result.locked ? { email: req.body?.email } : { email: req.body?.email, reason: result.error },
                            ipAddress: req.ip,
                            userAgent: req.headers['user-agent'],
                            // 실패 — req.user 없음. 시도한 email 만 actor 로 표시.
                            actor: { email: req.body?.email },
                        });
                    } catch (e) { log.warn('[audit] login.failed 기록 실패:', e); }
                })();
                res.status(401).json(unauthorized(result.error || '로그인에 실패했습니다', result.errorDetails));
                return;
            }

            if (result.token && result.user) auditLoginSucceeded(req, result.user, { method: 'password' });

            // 모바일(iOS) 신호: returnRefreshToken=true 면 쿠키 미설정, refresh token 을 body 로 반환 (축 2)
            const mobileMode = req.body?.returnRefreshToken === true;
            if (result.token && result.user && mobileMode) {
                const { issuedAtSec, ...mobileBody } = result;
                res.json(success({ ...mobileBody, refreshToken: generateRefreshToken(result.user, issuedAtSec) }));
                return;
            }
            if (result.token) {
                setTokenCookie(res, result.token);
                if (result.user) {
                    setRefreshTokenCookie(res, generateRefreshToken(result.user, result.issuedAtSec));
                }
            }
            // 보안 점검 A4 — 쿠키 모드는 access 토큰을 httpOnly 쿠키에만 둔다(본문에 실으면 XSS 로 반출 가능)
            const { token: _cookieOnlyToken, issuedAtSec: _issuedAtSec, ...body } = result;
            res.json(success(body));
        } catch (error) {
            log.error('[Login] 오류:', error);
            res.status(500).json(internalError('로그인 처리 중 오류가 발생했습니다'));
        }
    }

    /**
     * POST /api/auth/logout - 로그아웃
     * #8 연동: 토큰 블랙리스트에 추가하여 재사용 방지
     * #24 연동: 표준 API 응답 형식
     */
    private async logout(req: Request, res: Response): Promise<void> {
        const pending: Promise<boolean>[] = [];
        const authHeader = req.headers.authorization;
        if (authHeader) {
            const token = extractToken(authHeader);
            if (token) {
                pending.push(blacklistToken(token));
            }
        }
        // 쿠키 토큰도 블랙리스트에 추가
        const cookieToken = req.cookies?.[AUTH_COOKIES.ACCESS];
        if (cookieToken) {
            pending.push(blacklistToken(cookieToken));
        }
        // Refresh 토큰: 블랙리스트 + activeSessionMap 정리 (bug_004)
        // 모바일(iOS)은 쿠키가 없어 body.refreshToken 으로 전달 (축 2) — 웹 쿠키와 병존, 둘 다 폐기
        const bodyRefreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined;
        let refreshUserId: string | undefined;
        for (const refreshToken of new Set([req.cookies?.refresh_token, bodyRefreshToken])) {
            if (!refreshToken) continue;
            // 서명이 맞는 토큰만(만료 무시) — 위조 토큰으로 다른 사용자의 세션을 지우지 못하게
            const decoded = verifySignatureIgnoringExpiry(refreshToken);
            if (decoded?.userId && decoded.jti) {
                refreshUserId = String(decoded.userId);
                removeSessionFromMap(refreshUserId, decoded.jti);
            }
            pending.push(blacklistToken(refreshToken));
        }
        // 보안 점검 A6 — 폐기 기록이 끝난 뒤 응답한다(응답 직후 같은 토큰 재사용 경쟁 방지)
        await Promise.all(pending);
        clearTokenCookie(res);

        // Phase 7 lifecycle hook — 사용자별 MCP 서버 graceful kill (per_session)
        // access 가 만료·무효라 req.user 가 없으면(optionalAuth) 서명 검증된 refresh 의 userId 를 쓴다
        const uid = req.user?.id ?? refreshUserId;
        if (uid !== undefined) {
            void import('../runtime-ports/tool-runtime').then(m => m.getToolRuntime().onUserLogout(String(uid))).catch(() => { /* noop */ });
        }

        res.json(success({ message: '로그아웃되었습니다' }));
    }

    /**
     * GET /api/auth/me - 현재 사용자 정보
     * #24 연동: 표준 API 응답 형식
     */
    private async getCurrentUser(req: Request, res: Response): Promise<void> {
        if (req.user) {
            // F22 Phase A: 활성 조직 컨텍스트 동봉 (없으면 null — 조직은 선택 구조)
            const org = await activeOrgFor(String(req.user.id ?? (req.user as { userId?: string }).userId ?? ''));
            res.json(success({ user: req.user, activeOrganization: org }));
            return;
        }
        // optionalAuth 라 user 없이도 통과. 여기서 토큰 유무로 분기:
        //  - 토큰이 아예 없음 = 순수 게스트 → 200 {user:null} (프론트 refresh/redirect 스팸 방지)
        //  - 토큰이 있었으나 user 없음 = 만료/무효 → 401 (ApiClient refresh 흐름으로 세션 복구 유도)
        const hadToken = !!(req.cookies?.[AUTH_COOKIES.ACCESS] || req.headers.authorization);
        if (hadToken) {
            res.status(401).json(unauthorized());
            return;
        }
        res.json(success({ user: null }));
    }

    /**
     * GET /api/auth/password - 비밀번호를 바꿀 때 무엇으로 본인을 확인할 수 있는지(설정 화면이 칸을 고른다)
     */
    private async getPasswordOptions(req: Request, res: Response): Promise<void> {
        const { passwordRequired, recentOAuthLogin } = await getReauthOptions({ userId: String(req.user!.id), token: req.token });
        res.setHeader('Cache-Control', 'no-store');
        res.json(success({ currentPasswordRequired: passwordRequired, recentOAuthLogin }));
    }

    /**
     * PUT /api/auth/password - 비밀번호 변경. currentPassword 가 없으면 방금 끝난 소셜 로그인으로 확인한다(AuthService.changePassword)
     * #24 연동: 표준 API 응답 형식
     */
    private async changePassword(req: Request, res: Response): Promise<void> {
        try {
            const authService = getAuthService();
            const { currentPassword, newPassword } = req.body;

            const user = req.user;
            if (!user?.id || !user?.email) {
                res.status(401).json(unauthorized('인증 정보가 불완전합니다'));
                return;
            }

            const result = await authService.changePassword({
                userId: String(user.id),
                currentEmail: user.email,
                currentPassword,
                newPassword,
                token: req.token,
            });

            if (!result.success) {
                const isAuthFail = CURRENT_PASSWORD_REASONS.has(result.errorDetails?.reason);
                res.status(isAuthFail ? 401 : 400).json(
                    isAuthFail
                        ? unauthorized(result.error || '현재 비밀번호가 일치하지 않습니다', result.errorDetails)
                        : badRequest(result.error || '비밀번호 변경 요청이 올바르지 않습니다', result.errorDetails)
                );
                return;
            }

            // GDPR follow-up — password.changed audit (warning severity, AlertSystem 자동)
            void (async () => {
                try {
                    const { getAuditService } = await import('../services/AuditService');
                    await getAuditService().logAudit({
                        action: 'password.changed',
                        userId: String(user.id),
                        resourceType: 'user',
                        resourceId: String(user.id),
                        details: { method: result.reauthMethod },
                        ipAddress: req.ip,
                        userAgent: req.headers['user-agent'],
                        actor: {
                            email: user.email,
                            role: 'role' in user ? (user as { role?: string }).role : undefined,
                        },
                    });
                } catch (e) { log.warn('[audit] password.changed 기록 실패:', e); }
            })();
            // 보안 점검 A2 — 기존 토큰(다른 기기 포함)은 방금 무효화됐다(AuthService.changePassword). 비밀번호를 바꾼
            // 이 기기에는 새 access·refresh 를 준다 — 서비스가 무효화 시각까지 기다린 뒤의 계정을 돌려준다. 그 사이 다시 끊겼으면 없다.
            // 쿠키로 인증한 요청(웹)은 쿠키로만, 헤더로 인증한 요청(모바일·CLI)은 본문으로 준다.
            const { user: fresh, issuedAtSec, reauthMethod: _reauthMethod, ...body } = result;
            if (!fresh) {
                clearTokenCookie(res);
                res.json(success(body));
                return;
            }
            const newAccessToken = generateToken(fresh, issuedAtSec);
            const newRefreshToken = generateRefreshToken(fresh, issuedAtSec);
            if (!req.cookies?.[AUTH_COOKIES.ACCESS]) {
                res.json(success({ ...body, token: newAccessToken, refreshToken: newRefreshToken }));
                return;
            }
            setTokenCookie(res, newAccessToken);
            setRefreshTokenCookie(res, newRefreshToken);
            res.json(success(body));
        } catch (error) {
            if (error instanceof AppError) throw error; // 재인증 거절 — 상태·코드는 글로벌 errorHandler 가 낸다
            log.error('[ChangePassword] 오류:', error);
            res.status(500).json(internalError('비밀번호 변경 중 오류가 발생했습니다'));
        }
    }

    /**
     * POST /api/auth/refresh - 토큰 갱신
     * httpOnly 쿠키의 리프레시 토큰으로 새 액세스 + 리프레시 토큰 발급
     * 리프레시 토큰 로테이션: 사용된 리프레시 토큰은 블랙리스트 처리
     */
    private async refresh(req: Request, res: Response): Promise<void> {
        // 모바일(iOS) 모드: body.refreshToken 존재 자체가 신호 (축 2) — 쿠키 미설정,
        // 새 refresh token 을 body 로 반환 (앱은 Keychain 저장). 웹 쿠키 흐름과 병존.
        const bodyRefreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined;
        const mobileMode = !!bodyRefreshToken;
        const refreshToken = bodyRefreshToken ?? req.cookies?.refresh_token;

        if (!refreshToken) {
            res.status(401).json(unauthorized('리프레시 토큰이 없습니다'));
            return;
        }

        try {
            const payload = await verifyRefreshToken(refreshToken);
            if (!payload) {
                clearTokenCookie(res);
                res.status(401).json(unauthorized('유효하지 않은 리프레시 토큰입니다'));
                return;
            }

            const userManager = getUserManager();
            const issuedAtSec = tokenIssueTime();
            const user = await userManager.getUserById(payload.userId);

            if (!user || !user.is_active) {
                clearTokenCookie(res);
                res.status(401).json(unauthorized('사용자를 찾을 수 없습니다'));
                return;
            }

            if (isIssuedBeforeInvalidation(payload.iat, user.tokens_valid_after)) {
                clearTokenCookie(res);
                res.status(401).json(unauthorized('토큰이 무효화되었습니다'));
                return;
            }

            // 사용된 리프레시 토큰 블랙리스트 (토큰 로테이션) — 'rotated': 다시 오면 재사용 탐지(verifyRefreshToken)
            await blacklistToken(refreshToken, 'rotated');

            // bug_004: activeSessionMap에서 이전 세션 제거 (generateRefreshToken의 FIFO splice가
            //          다른 기기의 유효 세션을 실수로 blacklist 처리하는 것을 방지)
            const oldDecoded = jwt.decode(refreshToken) as { jti?: string } | null;
            if (oldDecoded?.jti && payload.userId) {
                removeSessionFromMap(String(payload.userId), oldDecoded.jti);
            }

            // 새 액세스 + 리프레시 토큰 발급
            const newAccessToken = generateToken(user, issuedAtSec);
            const newRefreshToken = generateRefreshToken(user, issuedAtSec);

            if (mobileMode) {
                log.info(`[Auth] 토큰 갱신 성공 (mobile): ${user.email}`);
                res.json(success({ token: newAccessToken, refreshToken: newRefreshToken, user }));
                return;
            }

            setTokenCookie(res, newAccessToken);
            setRefreshTokenCookie(res, newRefreshToken);

            log.info(`[Auth] 토큰 갱신 성공: ${user.email}`);
            // 보안 점검 A4 — 쿠키 모드는 새 access 토큰을 쿠키로만 준다
            res.json(success({ user }));
        } catch (error) {
            log.error('[Auth] 토큰 갱신 오류:', error);
            clearTokenCookie(res);
            res.status(500).json(internalError('토큰 갱신 중 오류가 발생했습니다'));
        }
    }

    /**
     * Express 라우터를 반환합니다.
     * @returns 설정된 Router 인스턴스
     */
    getRouter(): Router {
        return this.router;
    }
}

/**
 * AuthController 인스턴스를 생성하는 팩토리 함수
 *
 * @param serverPort - 서버 포트 번호 (선택적, 기본값: .env PORT)
 * @returns 설정된 Express Router
 */
export function createAuthController(serverPort?: number): Router {
    return new AuthController(serverPort).getRouter();
}
