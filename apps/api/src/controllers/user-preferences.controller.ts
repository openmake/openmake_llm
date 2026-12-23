/**
 * ============================================================
 * User Preferences Controller — Custom Instructions GET/PUT
 * ============================================================
 *
 * 사용자별 영구 system prompt 지시문 (Custom Instructions) 조회·갱신.
 * claude.ai / ChatGPT 의 Custom Instructions 동등 기능 — 매 chat 요청 시
 * ChatService 가 조회해서 system prompt 앞에 prepend.
 *
 * 도입 배경 (2026-05-26): T1~T9 분석 루프의 inter-turn verbosity 해결책.
 *
 * Endpoints:
 *   GET  /api/users/me/custom-instructions   — { customInstructions: string | null }
 *   PUT  /api/users/me/custom-instructions   — { customInstructions: string } body
 *   DELETE /api/users/me/account-protection-notice — 확인한 보안 알림 치우기(H-2)
 *   GET  /api/users/me/organizations         — { organizations: OrgMembership[], activeOrgId } (F22 Phase A)
 *   PUT  /api/users/me/active-organization   — { orgId: string | null } — 멤버인 조직만 활성화 가능
 *
 * 검증:
 *   - 인증 필수 (requireAuth)
 *   - 최대 길이: env CUSTOM_INSTRUCTIONS_MAX_CHARS (default 4000)
 *   - 빈 문자열 / null → NULL 로 정규화 (미적용)
 *
 * @module controllers/user-preferences
 */
import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware';
import { validate } from '../middlewares/validation';
import { getPool } from '../data/models/unified-database';
import { UserRepository } from '../data/repositories/user-repository';
import { ACCOUNT_PROTECTION_NOTICE_KEY } from '../data/account-protection-notice';
import { createLogger } from '../utils/logger';
import { success, internalError, unauthorized, badRequest } from '../utils/api-response';
import { membershipsFor, activeOrgFor, clearOrgMembershipCache } from '../services/org/membership-cache';
import { triggerMemberReconcile } from '../services/extensions/org-deployment';
import { ROLE_MODEL_FALLBACK_MODES, ROLE_MODEL_FALLBACK_PREFERENCE_KEY, isRoleModelFallbackMode } from '../config/role-model-fallback';
import { describeRoleModelFallback } from '../services/agent-task/model-switch';

const log = createLogger('UserPreferencesController');

const MAX_CHARS = Number(process.env.CUSTOM_INSTRUCTIONS_MAX_CHARS || '4000');

const activeOrgSchema = z.object({ orgId: z.string().trim().min(1).max(200).nullable() });

const updateSchema = z.object({
    customInstructions: z.string().max(MAX_CHARS, `최대 ${MAX_CHARS}자까지 허용됩니다.`).nullable(),
});

function getUserId(req: Request): string | null {
    if (!req.user) return null;
    if ('userId' in req.user && typeof (req.user as { userId?: unknown }).userId === 'string') {
        return (req.user as { userId: string }).userId;
    }
    if ('id' in req.user) {
        return String(req.user.id);
    }
    return null;
}

export function createUserPreferencesController(): Router {
    const router = Router();

    /**
     * GET /api/users/me/custom-instructions
     * 현재 사용자의 custom_instructions 조회.
     */
    router.get('/custom-instructions', requireAuth, async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('사용자 식별 실패'));
            return;
        }
        try {
            const repo = new UserRepository(getPool());
            const instructions = await repo.getCustomInstructions(userId);
            res.json(success({ customInstructions: instructions, maxChars: MAX_CHARS }));
        } catch (err) {
            log.error('custom_instructions 조회 실패:', err);
            res.status(500).json(internalError('지시문 조회 실패'));
        }
    });

    /**
     * PUT /api/users/me/custom-instructions
     * body: { customInstructions: string | null }
     */
    router.put(
        '/custom-instructions',
        requireAuth,
        validate(updateSchema),
        async (req: Request, res: Response) => {
            const userId = getUserId(req);
            if (!userId) {
                res.status(401).json(unauthorized('사용자 식별 실패'));
                return;
            }
            try {
                const { customInstructions } = req.body as { customInstructions: string | null };
                const repo = new UserRepository(getPool());
                await repo.updateCustomInstructions(userId, customInstructions);
                log.info(`custom_instructions 갱신: userId=${userId} len=${customInstructions?.length ?? 0}`);
                res.json(success({ saved: true, length: customInstructions?.trim().length ?? 0 }));
            } catch (err) {
                log.error('custom_instructions 갱신 실패:', err);
                res.status(500).json(internalError('지시문 저장 실패'));
            }
        },
    );

    /**
     * GET /api/users/me/preferences — 앱 설정 조회.
     * 미설정 키는 프론트 기본값 적용. { preferences: {...}, roleModelFallback: { default, orgMin } }
     * roleModelFallback — 사용자가 고르지 않았을 때 쓰일 전환 방식(관리자 기본값과 조직 하한 중 엄격한 쪽)과 조직 하한(없으면 null).
     */
    router.get('/preferences', requireAuth, async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('사용자 식별 실패'));
            return;
        }
        try {
            const repo = new UserRepository(getPool());
            const prefs = await repo.getPreferences(userId);
            res.json(success({ preferences: prefs, roleModelFallback: await describeRoleModelFallback(userId) }));
        } catch (err) {
            log.error('preferences 조회 실패:', err);
            res.status(500).json(internalError('설정 조회 실패'));
        }
    });

    /**
     * PUT /api/users/me/preferences — 앱 설정 부분 갱신(merge).
     * body: 허용 키만 수용 — 문자열(defaultModel/responseStyle/theme) + 불리언
     * (emailAlerts/saveHistory/memoryLearning) + 역할 모델 전환 방식(roleModelFallback: ask·auto·never). 알 수 없는 키는 무시.
     */
    router.put('/preferences', requireAuth, async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('사용자 식별 실패'));
            return;
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const STR_KEYS = ['defaultModel', 'responseStyle', 'theme'];
        const BOOL_KEYS = ['emailAlerts', 'saveHistory', 'memoryLearning'];
        const patch: Record<string, unknown> = {};
        for (const k of STR_KEYS) if (typeof body[k] === 'string' && (body[k] as string).length <= 200) patch[k] = body[k];
        for (const k of BOOL_KEYS) if (typeof body[k] === 'boolean') patch[k] = body[k];
        // 역할 모델 전환 방식(ask·auto·never) — 값이 정해진 키라 모르는 값은 무시하지 않고 거절한다(config/role-model-fallback)
        const fallbackMode = body[ROLE_MODEL_FALLBACK_PREFERENCE_KEY];
        if (fallbackMode !== undefined) {
            if (!isRoleModelFallbackMode(fallbackMode)) {
                res.status(400).json(badRequest(`${ROLE_MODEL_FALLBACK_PREFERENCE_KEY} 는 ${ROLE_MODEL_FALLBACK_MODES.join('·')} 중 하나여야 합니다`));
                return;
            }
            patch[ROLE_MODEL_FALLBACK_PREFERENCE_KEY] = fallbackMode;
        }
        if (Object.keys(patch).length === 0) {
            res.status(400).json({ error: 'INVALID_BODY', detail: '허용된 설정 키(문자열/불리언)가 없습니다' });
            return;
        }
        try {
            const repo = new UserRepository(getPool());
            const merged = await repo.updatePreferences(userId, patch);
            log.info(`preferences 갱신: userId=${userId} keys=${Object.keys(patch).join(',')}`);
            res.json(success({ saved: true, preferences: merged }));
        } catch (err) {
            log.error('preferences 갱신 실패:', err);
            res.status(500).json(internalError('설정 저장 실패'));
        }
    });

    /**
     * DELETE /api/users/me/account-protection-notice — 확인한 보안 알림을 치운다(보안 점검 H-2).
     * 알림은 서버가 적고 GET /preferences 의 accountProtectionNotice 로 내려간다. 없어도 성공이다.
     */
    router.delete('/account-protection-notice', requireAuth, async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('사용자 식별 실패'));
            return;
        }
        try {
            await new UserRepository(getPool()).removePreference(userId, ACCOUNT_PROTECTION_NOTICE_KEY);
            res.json(success({ dismissed: true }));
        } catch (err) {
            log.error('보안 알림 확인 처리 실패:', err);
            res.status(500).json(internalError('알림 확인 처리 실패'));
        }
    });

    /**
     * GET /api/users/me/organizations — 내 조직 멤버십 + 활성 조직 (조직 스위처 재료).
     */
    router.get('/organizations', requireAuth, async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('사용자 식별 실패'));
            return;
        }
        const [organizations, active] = await Promise.all([membershipsFor(userId), activeOrgFor(userId)]);
        res.json(success({ organizations, activeOrgId: active?.orgId ?? null, activeOrgRole: active?.orgRole ?? null, extensionDeploymentsEnabled: true }));
    });

    /**
     * PUT /api/users/me/active-organization — body { orgId: string | null }.
     * 멤버가 아닌 조직은 400. null 이면 개인 컨텍스트로 복귀.
     */
    router.put('/active-organization', requireAuth, validate(activeOrgSchema), async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('사용자 식별 실패'));
            return;
        }
        const { orgId } = req.body as z.infer<typeof activeOrgSchema>;
        try {
            if (orgId !== null) {
                clearOrgMembershipCache(userId);
                const list = await membershipsFor(userId);
                if (!list.some((m) => m.orgId === orgId)) {
                    res.status(400).json(badRequest('속하지 않은 조직입니다.'));
                    return;
                }
            }
            const repo = new UserRepository(getPool());
            await repo.updatePreferences(userId, { activeOrgId: orgId });
            clearOrgMembershipCache(userId);
            const active = await activeOrgFor(userId);
            log.info(`활성 조직 변경: userId=${userId} orgId=${orgId ?? 'none'}`);
            // 조직 배포 모드(§8-1) — 새 활성 조직의 자동 설치 항목을 맞춘다(fire-and-forget)
            if (active) triggerMemberReconcile(userId);
            res.json(success({ activeOrgId: active?.orgId ?? null, activeOrgRole: active?.orgRole ?? null, extensionDeploymentsEnabled: true }));
        } catch (err) {
            log.error('활성 조직 변경 실패:', err);
            res.status(500).json(internalError('활성 조직 저장 실패'));
        }
    });

    return router;
}
