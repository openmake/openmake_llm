/**
 * 연결된 로그인 — 자기 계정에 붙은 OAuth 신원을 보고 끊는다(설정 → 보안). 마운트 `/api/auth/identities`.
 *
 * 대상 계정은 늘 로그인한 사용자다. 요청으로 계정을 고르는 자리가 없다.
 * 제공자의 사용자 번호(subject)는 내주지 않는다 — 화면에 쓸 곳이 없다(데이터 내보내기에는 싣는다).
 *
 * @module controllers/auth-identities
 */
import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../auth';
import { hasKnownPassword } from '../data/user-password-check';
import { keepsLoginMethod, listOAuthIdentities, unlinkOAuthIdentity } from '../data/oauth-identities';
import { getAuthService } from '../services/AuthService';
import { success, notFound } from '../utils/api-response';
import { AppError, asyncHandler } from '../utils/error-handler';
import { createLogger } from '../utils/logger';

const log = createLogger('AuthIdentitiesController');

const HTTP_CONFLICT = 409;

function auditUnlinked(req: Request, userId: string, provider: string): void {
    void (async () => {
        try {
            const { getAuditService } = await import('../services/AuditService');
            await getAuditService().logAudit({
                action: 'user.oauth_identity_unlinked',
                userId,
                resourceType: 'user',
                resourceId: userId,
                details: { provider },
                ipAddress: req.ip,
                userAgent: req.headers['user-agent'],
                actor: { email: req.user?.email, role: req.user?.role },
            });
        } catch (e) { log.warn('[audit] user.oauth_identity_unlinked 기록 실패:', e); }
    })();
}

export function createAuthIdentitiesController(): Router {
    const router = Router();

    /** GET / — 연결된 제공자와 연결 시각. canDisconnect 는 화면이 단추를 고르는 데만 쓴다(허용 판정은 끊을 때 다시 한다) */
    router.get('/', requireAuth, asyncHandler(async (req: Request, res: Response) => {
        const userId = String(req.user!.id);
        const [linked, passwordKnown] = await Promise.all([listOAuthIdentities(userId), hasKnownPassword(userId)]);
        const providers = linked.map((i) => i.provider);
        const usable = getAuthService().getAvailableProviders();
        res.setHeader('Cache-Control', 'no-store');
        res.json(success({
            identities: linked.map(({ provider, connectedAt }) => ({
                provider, connectedAt, canDisconnect: passwordKnown || keepsLoginMethod(providers, provider, usable),
            })),
        }));
    }));

    /** DELETE /:provider — 연결을 끊는다. 이미 열린 로그인은 그대로다 */
    router.delete('/:provider', requireAuth, asyncHandler(async (req: Request, res: Response) => {
        const userId = String(req.user!.id);
        const { provider } = req.params;
        const result = await unlinkOAuthIdentity(userId, provider, getAuthService().getAvailableProviders());
        if (result === 'not_linked') {
            res.status(404).json(notFound('연결된 로그인'));
            return;
        }
        if (result === 'last_login_method') {
            throw new AppError('마지막 로그인 수단이라 끊을 수 없습니다. 비밀번호를 먼저 정하세요.', HTTP_CONFLICT, true, 'LAST_LOGIN_METHOD');
        }
        auditUnlinked(req, userId, provider);
        res.json(success({ provider }));
    }));

    return router;
}
