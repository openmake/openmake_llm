/**
 * ============================================================
 * Skills User Assignment Sub-Router — 사용자별 개인 스킬 할당
 * ============================================================
 *
 * skills.routes.ts 에서 추출. mount path: `/api/agents/skills` 의 sub-router.
 *
 * 엔드포인트:
 *   GET    /user-assigned          — 현재 사용자의 개인 할당 스킬 목록
 *   POST   /:skillId/user-assign   — 개인 스킬 할당 (priority)
 *   DELETE /:skillId/user-assign   — 개인 스킬 할당 해제
 *
 * @module routes/skills-user-assign.routes
 */
import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../../../auth';
import { validate } from '../../../middlewares/validation';
import { asyncHandler } from '../../../utils/error-handler';
import { success, notFound, unauthorized } from '../../../utils/api-response';
import { assignSkillSchema } from '../../../schemas/agents.schema';
import { getSkillManager } from '../skill-manager';
import { canAssignPersonally, canViewSkill, forViewer } from '../data/skill-authz';
import { createLogger } from '../../../utils/logger';

const logger = createLogger('SkillsUserAssignRoutes');

const router = Router();

function extractUserId(req: Request): string | undefined {
    return (req.user && 'userId' in req.user
        ? (req.user as { userId: string }).userId
        : req.user?.id?.toString());
}

router.get('/user-assigned', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const userId = extractUserId(req);
    if (!userId) {
        res.status(401).json(unauthorized('인증 필요'));
        return;
    }
    const skills = await getSkillManager().getUserSkills(userId);
    res.json(success(skills.map((s) => forViewer(s, { userId, userRole: req.user?.role || 'user' }))));
}));

router.post('/:skillId/user-assign', requireAuth, validate(assignSkillSchema), asyncHandler(async (req: Request, res: Response) => {
    const { skillId } = req.params;
    const userId = extractUserId(req);
    if (!userId) {
        res.status(401).json(unauthorized('인증 필요'));
        return;
    }

    // 배정한 스킬의 본문은 내 프롬프트와 목록에 실린다 — 볼 수 없는 스킬은 없는 것과 같게 답한다
    const skill = await getSkillManager().getSkillById(skillId);
    if (!skill || !canViewSkill(skill, { userId, userRole: req.user?.role || 'user' })) {
        res.status(404).json(notFound('스킬'));
        return;
    }
    // 볼 수는 있어도 자기 대화에 실을 수는 없는 것(관리자가 보는 남의 비공개 스킬) — 받아 두면 배정했다고 보이고 아무것도 실리지 않는다
    if (!canAssignPersonally(skill, userId)) {
        res.status(409).json({ error: 'SKILL_PRIVATE', detail: '다른 사용자의 비공개 스킬은 자기에게 할당할 수 없습니다. 공개한 뒤 할당하세요.' });
        return;
    }
    if (skill.status && skill.status !== 'active') {
        res.status(409).json({ error: 'SKILL_NOT_ACTIVE', detail: `status=${skill.status} 인 스킬은 할당할 수 없습니다. 먼저 승인하세요.` });
        return;
    }

    const priority: number = typeof req.body?.priority === 'number' ? req.body.priority : 0;
    await getSkillManager().assignSkillToUser(userId, skillId, priority);
    logger.info(`개인 스킬 할당: userId=${userId}, skillId=${skillId}`);
    res.json(success({ assigned: true, skillId, userId }));
}));

router.delete('/:skillId/user-assign', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const { skillId } = req.params;
    const userId = extractUserId(req);
    if (!userId) {
        res.status(401).json(unauthorized('인증 필요'));
        return;
    }

    await getSkillManager().removeSkillFromUser(userId, skillId);
    logger.info(`개인 스킬 할당 해제: userId=${userId}, skillId=${skillId}`);
    res.json(success({ unassigned: true, skillId, userId }));
}));

export default router;
