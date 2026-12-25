/**
 * ============================================================
 * Admin Controller
 * ============================================================
 * 관리자 전용 사용자 관리 API
 */

import { Request, Response, Router } from 'express';
import { getUserManager, UserRole, USER_ROLES, isUserRole } from '../data/user-manager';
import { requireAuth, requireAdmin, clearSessionsForUser } from '../auth';
import { createLogger } from '../utils/logger';
import { success, badRequest, notFound, internalError, error as apiError, ErrorCodes } from '../utils/api-response';
import { AppError } from '../utils/error-handler';
import { validatePasswordComplexity } from '../services/AuthService';
import { listAlertHistory, exportAlertHistoryCsv, getAlertStats, getLlmPoolStats, acknowledgeAlert } from './admin-alerts.controller';
import { getConversations, getStats, exportConversations } from './admin-conversations.controller';
import type { AuditAction } from '../config/audit-actions';
import { PAGINATION } from '../config/http-data-limits';

const log = createLogger('AdminController');

/** 쿼리 값이 1 이상의 안전한 정수면 그 수, 아니면 undefined(빈 값·음수·0·소수·숫자 아님·배열) */
function positiveInt(v: unknown): number | undefined {
    if (typeof v !== 'string' || !/^\d+$/.test(v)) return undefined;
    const n = Number(v);
    return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

/** 도메인 AppError(마지막 관리자 보호 409 등)는 그 상태·메시지로 응답한다 — 500 으로 삼키지 않는다. */
function sendAppError(res: Response, err: unknown): boolean {
    if (!(err instanceof AppError)) return false;
    res.status(err.statusCode).json(apiError(err.code ?? ErrorCodes.INTERNAL_ERROR, err.message));
    return true;
}

/**
 * 관리자 전용 사용자 관리 컨트롤러
 * 
 * @class AdminController
 * @description
 * - 사용자 목록 조회 및 검색
 * - 사용자 정보 수정 및 역할 변경
 * - 사용자 삭제
 * - 모든 API는 인증 + 관리자 권한 필수
 */
class AdminController {
    /** Express 라우터 인스턴스 */
    private router: Router;

    /**
     * AdminController 인스턴스를 생성합니다.
     * 인증 및 관리자 권한 미들웨어를 자동 적용합니다.
     */
    constructor() {
        this.router = Router();
        this.setupRoutes();
    }

    private setupRoutes(): void {
        // 모든 라우트에 인증 및 관리자 권한 필요
        this.router.use(requireAuth);
        this.router.use(requireAdmin);

        this.router.get('/users', this.getUsers.bind(this));
        this.router.post('/users', this.createUser.bind(this));
        this.router.get('/users/stats', this.getUserStats.bind(this));
        this.router.put('/users/:id', this.updateUser.bind(this));
        this.router.put('/users/:id/role', this.changeUserRole.bind(this));
        this.router.delete('/users/:id', this.deleteUser.bind(this));

        // GDPR Phase D — 14세 미만 셀프 동의 admin endpoint
        this.router.get('/guardian-consent-pending', this.listGuardianPending.bind(this));
        this.router.post('/users/:id/guardian-verify', this.verifyGuardianConsent.bind(this));

        // GDPR Phase D follow-up — alert_history 조회 (admin dashboard 용)
        this.router.get('/alerts/history', listAlertHistory);
        // alert_history CSV export (운영자 reporting/compliance)
        this.router.get('/alerts/export', exportAlertHistoryCsv);
        // alert_history 통계 (대시보드 요약 카드용)
        this.router.get('/alerts/stats', getAlertStats);
        // LLM Model Pool routing 통계 (PR #98 follow-up)
        this.router.get('/llm-pool/stats', getLlmPoolStats);
        // alert_history acknowledge (확인 처리) — 운영자 ID/시간 기록
        this.router.post('/alerts/:id/acknowledge', acknowledgeAlert);

        // 관리자용 대화 목록 (모든 사용자 대화 조회)
        this.router.get('/stats', getStats);
        this.router.get('/conversations/export', exportConversations);
        this.router.get('/conversations', getConversations);
    }

    /**
     * POST /api/admin/users - 새 사용자 생성 (관리자)
     */
    private async createUser(req: Request, res: Response): Promise<void> {
        try {
            const userManager = getUserManager();
            const { username: rawUsername, email, password, role } = req.body as { username?: unknown; email?: string; password?: string; role?: string };

            if (!email || !email.includes('@')) {
                res.status(400).json(badRequest('유효한 이메일을 입력하세요'));
                return;
            }
            // 자체 가입과 동일한 비밀번호 정책 적용 (updateUser 와 동일 — 인라인 6자 기준 제거)
            if (!password) {
                res.status(400).json(badRequest('비밀번호를 입력하세요'));
                return;
            }
            const passwordValidation = validatePasswordComplexity(password);
            if (!passwordValidation.valid) {
                res.status(400).json(badRequest(passwordValidation.errors.join(', '), passwordValidation.details));
                return;
            }
            // 이름(선택) — 글자만 받고 앞뒤 공백을 뗀다. 비면 넘기지 않는다(userManager 가 이메일을 이름으로 쓴다).
            if (rawUsername != null && typeof rawUsername !== 'string') {
                res.status(400).json(badRequest('이름 형식이 올바르지 않습니다'));
                return;
            }
            const username = typeof rawUsername === 'string' ? rawUsername.trim() || undefined : undefined;
            const userRole: UserRole = isUserRole(role) ? role : USER_ROLES.USER;

            const newUser = await userManager.createUser({ username, email, password, role: userRole, emailVerified: true });
            if (!newUser) {
                res.status(409).json(badRequest('이미 사용 중인 이메일입니다'));
                return;
            }

            log.info(`관리자가 사용자 생성: ${newUser.email} (${userRole})`);
            // 관리자로 만든 것은 역할을 올린 것과 같은 일이다 — 같은 동작으로 남겨 운영자에게 알린다
            const asAdmin = userRole === USER_ROLES.ADMIN;
            this.auditUserChange(req, asAdmin ? 'user.role_changed' : 'user.register', String(newUser.id), { ...(asAdmin ? { newRole: userRole } : {}), targetEmail: newUser.email, createdByAdmin: true });
            res.status(201).json(success({ user: newUser }));
        } catch (error) {
            // 이미 있는 이름(USERNAME_TAKEN 409)은 그 상태·문구로
            if (sendAppError(res, error)) return;
            log.error('[Admin Create User] 오류:', error);
            res.status(500).json(internalError('사용자 생성 실패'));
        }
    }

    /**
     * GET /api/admin/users - 사용자 목록
     * page·limit 은 1 이상 정수만 받고(아니면 기본값) limit 은 상한까지 — 음수 OFFSET·LIMIT 로 500 이 나거나 한 번에 전체를 읽지 않게.
     * role 은 아는 역할만, search 는 글자 하나만(같은 이름을 여러 번 주면 배열이 된다).
     */
    private async getUsers(req: Request, res: Response): Promise<void> {
        try {
            const userManager = getUserManager();
            const { page, limit, role, search } = req.query;
            if (role !== undefined && (typeof role !== 'string' || !isUserRole(role))) {
                res.status(400).json(badRequest('유효하지 않은 역할입니다'));
                return;
            }

            const result = await userManager.getAllUsers({
                page: positiveInt(page) ?? 1,
                limit: Math.min(positiveInt(limit) ?? PAGINATION.USERS_DEFAULT_LIMIT, PAGINATION.USERS_MAX_LIMIT),
                role,
                search: typeof search === 'string' ? search : undefined,
            });

            res.json(success(result));
        } catch (error) {
            log.error('[Admin Users] 오류:', error);
            res.status(500).json(internalError('사용자 목록 조회 실패'));
        }
    }

    /**
     * GET /api/admin/users/stats - 사용자 통계
     */
    private async getUserStats(req: Request, res: Response): Promise<void> {
        try {
            const userManager = getUserManager();
            const stats = await userManager.getStats();
            res.json(success(stats));
        } catch (error) {
            log.error('[Admin Stats] 오류:', error);
            res.status(500).json(internalError('사용자 통계 조회 실패'));
        }
    }

    /**
     * PUT /api/admin/users/:id - 사용자 정보 수정
     */
    private async updateUser(req: Request, res: Response): Promise<void> {
        try {
            const userManager = getUserManager();
            const userId = req.params.id;
            const { email, role, is_active, password } = req.body as { email?: string; role?: UserRole; is_active?: boolean; password?: string };

            // 자체 가입과 동일한 비밀번호 정책(PASSWORD_POLICY 길이+복잡도) 적용 — 관리자 경로만
            // 느슨한 인라인 기준(6자)이 남아 정책이 갈라지던 것을 통일.
            if (password !== undefined) {
                if (typeof password !== 'string') {
                    res.status(400).json(badRequest('비밀번호 형식이 올바르지 않습니다'));
                    return;
                }
                const passwordValidation = validatePasswordComplexity(password);
                if (!passwordValidation.valid) {
                    res.status(400).json(badRequest(passwordValidation.errors.join(', '), passwordValidation.details));
                    return;
                }
            }

            // changeUserRole 과 같은 검증 — 이 경로만 임의 문자열을 DB 에 넘기던 것을 막는다.
            if (role !== undefined && !isUserRole(role)) {
                res.status(400).json(badRequest('유효하지 않은 역할입니다'));
                return;
            }

            // 감사 기록은 "실제로 바뀐" 필드만 남긴다 — 수정 전 값을 먼저 읽어 둔다.
            const before = await userManager.getUserById(userId);
            const user = await userManager.updateUser(userId, { email, role, is_active, password });

            if (!user) {
                res.status(404).json(notFound('사용자'));
                return;
            }

            // 보안 점검 A2 — 관리자 재설정도 자가 변경과 같다: 이전 토큰은 updateUser 의 같은 UPDATE 가
            // tokens_valid_after 로 끊었고, 여기서 남은 리프레시 세션을 정리한다.
            if (password !== undefined) clearSessionsForUser(userId);

            log.info(`사용자 정보 수정: ${user.email}`);
            // changeUserRole 과 같은 정책 — 이 경로로 바꿔도 같은 기록이 남아야 한다.
            if (before && before.role !== user.role) {
                this.auditUserChange(req, 'user.role_changed', userId, { newRole: user.role, targetEmail: user.email });
            }
            if (before && before.is_active !== user.is_active) {
                this.auditUserChange(req, 'user.active_changed', userId, { isActive: user.is_active, targetEmail: user.email });
            }
            if (before && before.email !== user.email) {
                this.auditUserChange(req, 'user.email_changed', userId, { previousEmail: before.email, newEmail: user.email });
            }
            // 비밀번호는 값·해시를 남기지 않는다 — 바꿨다는 사실만.
            if (password !== undefined) {
                this.auditUserChange(req, 'password.changed', userId, { targetEmail: user.email });
            }
            res.json(success({ user }));
        } catch (error) {
            if (sendAppError(res, error)) return;
            log.error('[Admin Update User] 오류:', error);
            res.status(500).json(internalError('사용자 정보 수정 실패'));
        }
    }

    /**
     * 관리자가 다른 사용자를 수정한 사실을 감사 기록으로 남긴다.
     * 응답을 막지 않고, 기록 실패는 경고 로그만 남긴다(changeUserRole 과 같은 정책).
     */
    private auditUserChange(req: Request, action: AuditAction, targetUserId: string, details: Record<string, unknown>): void {
        void (async () => {
            try {
                const adminId = String('userId' in req.user! ? req.user!.userId : req.user!.id);
                const { getAuditService } = await import('../services/AuditService');
                await getAuditService().logAudit({
                    action,
                    userId: adminId,
                    resourceType: 'user',
                    resourceId: targetUserId,
                    details,
                    ipAddress: req.ip,
                    userAgent: req.headers['user-agent'],
                    actor: {
                        email: 'email' in req.user! ? (req.user as { email?: string }).email : undefined,
                        role: 'role' in req.user! ? (req.user as { role?: string }).role : undefined,
                    },
                });
            } catch (e) { log.warn(`[audit] ${action} 기록 실패:`, e); }
        })();
    }

    /**
     * PUT /api/admin/users/:id/role - 사용자 역할 변경
     */
    private async changeUserRole(req: Request, res: Response): Promise<void> {
        try {
            const userManager = getUserManager();
            const userId = req.params.id;
            const { role } = req.body;

            if (!isUserRole(role)) {
                res.status(400).json(badRequest('유효하지 않은 역할입니다'));
                return;
            }

            const user = await userManager.changeRole(userId, role);

            if (!user) {
                res.status(404).json(notFound('사용자'));
                return;
            }

            log.info(`사용자 역할 변경: ${user.email} -> ${role}`);
            // user.role_changed audit (critical, AlertSystem 자동) — admin 권한 변화 가시성
            void (async () => {
                try {
                    const adminId = String('userId' in req.user! ? req.user!.userId : req.user!.id);
                    const { getAuditService } = await import('../services/AuditService');
                    await getAuditService().logAudit({
                        action: 'user.role_changed',
                        userId: adminId,
                        resourceType: 'user',
                        resourceId: userId,
                        details: { newRole: role, targetEmail: user.email },
                        ipAddress: req.ip,
                        userAgent: req.headers['user-agent'],
                        actor: {
                            email: 'email' in req.user! ? (req.user as { email?: string }).email : undefined,
                            role: 'role' in req.user! ? (req.user as { role?: string }).role : undefined,
                        },
                    });
                } catch (e) { log.warn('[audit] user.role_changed 기록 실패:', e); }
            })();
            res.json(success({ user }));
        } catch (error) {
            if (sendAppError(res, error)) return;
            log.error('[Admin Change Role] 오류:', error);
            res.status(500).json(internalError('사용자 역할 변경 실패'));
        }
    }

    /**
     * DELETE /api/admin/users/:id - 사용자 삭제
     */
    private async deleteUser(req: Request, res: Response): Promise<void> {
        try {
            const userManager = getUserManager();
            const userId = req.params.id;

            // 자기 자신 삭제 방지 (BUG-R3-006: String()으로 통일하여 타입 불일치 해소)
            const currentUserId = String('userId' in req.user! ? req.user!.userId : req.user!.id);
            if (String(userId) === currentUserId) {
                res.status(400).json(badRequest('자기 자신은 삭제할 수 없습니다'));
                return;
            }

            const deleteSuccess = await userManager.deleteUser(userId);

            if (!deleteSuccess) {
                res.status(400).json(badRequest('삭제할 수 없습니다 (존재하지 않는 사용자)'));
                return;
            }

            log.info(`사용자 삭제: ID ${userId}`);
            // GDPR Article 17 — user.deleted audit (critical, AlertSystem 자동)
            void (async () => {
                try {
                    const { getAuditService } = await import('../services/AuditService');
                    await getAuditService().logAudit({
                        action: 'user.deleted',
                        userId: currentUserId,  // admin actor
                        resourceType: 'user',
                        resourceId: userId,
                        ipAddress: req.ip,
                        userAgent: req.headers['user-agent'],
                        actor: {
                            email: 'email' in req.user! ? (req.user as { email?: string }).email : undefined,
                            role: 'role' in req.user! ? (req.user as { role?: string }).role : undefined,
                        },
                    });
                } catch (e) { log.warn('[audit] user.deleted 기록 실패:', e); }
            })();
            res.json(success({ deleted: true }));
        } catch (error) {
            if (sendAppError(res, error)) return;
            log.error('[Admin Delete User] 오류:', error);
            res.status(500).json(internalError('사용자 삭제 실패'));
        }
    }

    /**
     * GET /api/admin/guardian-consent-pending — 14세 미만 가입 대기 list (GDPR Phase D)
     */
    private async listGuardianPending(_req: Request, res: Response): Promise<void> {
        try {
            const { getPool } = await import('../data/models/unified-database');
            const r = await getPool().query(
                `SELECT g.id, g.user_id, g.guardian_email, g.status, g.created_at,
                        u.username, u.email AS user_email, u.birth_date
                 FROM guardian_consent_pending g
                 JOIN users u ON u.id = g.user_id
                 WHERE g.status = 'pending'
                 ORDER BY g.created_at ASC
                 LIMIT 200`,
            );
            res.json(success({ pending: r.rows }));
        } catch (error) {
            log.error('[Admin Guardian List] 오류:', error);
            res.status(500).json(internalError('보류 list 조회 실패'));
        }
    }

    /**
     * POST /api/admin/users/:id/guardian-verify — 14세 미만 동의 verify (GDPR Phase D)
     * body: { decision: 'verified' | 'rejected', reason?: string }
     */
    private async verifyGuardianConsent(req: Request, res: Response): Promise<void> {
        try {
            const userId = req.params.id;
            const { decision, reason } = req.body as { decision?: string; reason?: string };
            if (decision !== 'verified' && decision !== 'rejected') {
                res.status(400).json(badRequest('decision 은 verified 또는 rejected 여야 합니다'));
                return;
            }
            const adminId = String('userId' in req.user! ? req.user!.userId : req.user!.id);
            const { getPool } = await import('../data/models/unified-database');
            const pool = getPool();

            const upd = await pool.query(
                `UPDATE guardian_consent_pending
                 SET status = $2, reason = $3, verified_at = NOW(), verified_by_admin_id = $4
                 WHERE user_id = $1 AND status = 'pending'
                 RETURNING id`,
                [userId, decision, reason || null, adminId],
            );
            if (upd.rowCount === 0) {
                res.status(404).json(badRequest('보류 row 없음 또는 이미 처리됨'));
                return;
            }

            await pool.query(
                `UPDATE users
                 SET minor_status = $2, is_active = $3
                 WHERE id = $1`,
                [userId, decision === 'verified' ? 'minor_verified' : 'minor_rejected', decision === 'verified'],
            );

            log.info(`[GDPR-D] guardian verify user=${userId} decision=${decision} admin=${adminId}`);
            res.json(success({ user_id: userId, decision }));
        } catch (error) {
            log.error('[Admin Guardian Verify] 오류:', error);
            res.status(500).json(internalError('동의 verify 실패'));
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
 * AdminController 인스턴스를 생성하는 팩토리 함수
 * 
 * @returns 설정된 Express Router
 */
export function createAdminController(): Router {
    return new AdminController().getRouter();
}
