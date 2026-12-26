/**
 * ============================================================
 * Agent Routes - AI 에이전트 관리 API 라우트
 * ============================================================
 *
 * 시스템/커스텀 에이전트 조회, RLHF 피드백 수집, 품질 분석(관리자)을 담당하는 REST API입니다.
 * 스킬 CRUD 와 에이전트-스킬 연결 라우트는 skill-runtime add-on 으로 분리되었습니다 (2026-09-19).
 *
 * @module routes/agents.routes
 */

import { Router, Request, Response } from 'express';
import { getAllAgents, getAgentById, getAgentCategories, getAgentStats } from '../agents';
import { getAgentLearningSystem } from '../agents/learning';
import { success, notFound } from '../utils/api-response';
import { asyncHandler } from '../utils/error-handler';
import { requireAuth, requireAdmin, optionalAuth } from '../auth';
import { validate } from '../middlewares/validation';
import { agentFeedbackSchema } from '../schemas/agents.schema';

const router = Router();

// ================================================
// 에이전트 조회
// ================================================

/**
 * GET /api/agents
 * 전체 에이전트 목록 — 시스템 에이전트(general + 켜진 add-on 이 싣는 에이전트)만.
 * (2026-05-26: CustomAgentBuilder 제거)
 */
router.get('/', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const agents = getAllAgents();
    res.json(success({
        agents,
        total: agents.length,
        systemAgents: agents.length,
    }));
}));

/**
 * GET /api/agents/categories
 * 카테고리별 에이전트
 */
router.get('/categories', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    res.json(success(getAgentCategories()));
}));

/**
 * GET /api/agents/stats
 * 에이전트 통계
 */
router.get('/stats', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    res.json(success(getAgentStats()));
}));

// ================================================
// 피드백 통계 (/:id 라우트보다 먼저 등록해야 Express 라우트 매칭 충돌 방지)
// ================================================

/**
 * GET /api/agents/feedback/stats
 * 전체 피드백 통계 (관리자)
 */
router.get('/feedback/stats', requireAuth, requireAdmin, asyncHandler(async (req: Request, res: Response) => {
    const learningSystem = getAgentLearningSystem();
    res.json(success(learningSystem.getOverallStats()));
}));

// ================================================
// 피드백 시스템
// ================================================

/**
 * POST /api/agents/:id/feedback
 * 에이전트 피드백 제출
 */
router.post('/:id/feedback', requireAuth, validate(agentFeedbackSchema), asyncHandler(async (req: Request, res: Response) => {
    const agentId = req.params.id;
    const { rating, comment, query, response, tags } = req.body;

    const learningSystem = getAgentLearningSystem();
    const feedback = await learningSystem.collectFeedback({
        agentId,
        userId: (req.user && 'userId' in req.user ? req.user.userId : req.user?.id?.toString()),
        rating,
        comment,
        query,
        response,
        tags
    });

    // 개선용 신호 수집을 껐거나 저장하지 못했다
    if (!feedback) { res.json(success({ recorded: false })); return; }
    res.status(201).json(success(feedback));
}));

/**
 * GET /api/agents/:id/quality
 * 에이전트 품질 점수 (관리자)
 */
router.get('/:id/quality', requireAuth, requireAdmin, asyncHandler(async (req: Request, res: Response) => {
    const agentId = req.params.id;
    const learningSystem = getAgentLearningSystem();
    res.json(success(learningSystem.calculateQualityScore(agentId)));
}));

/**
 * GET /api/agents/:id/failures
 * 에이전트 실패 패턴 분석 (관리자)
 */
router.get('/:id/failures', requireAuth, requireAdmin, asyncHandler(async (req: Request, res: Response) => {
    const agentId = req.params.id;
    const learningSystem = getAgentLearningSystem();
    res.json(success(learningSystem.analyzeFailurePatterns(agentId)));
}));

/**
 * GET /api/agents/:id/improvements
 * 프롬프트 개선 제안 (관리자)
 */
router.get('/:id/improvements', requireAuth, requireAdmin, asyncHandler(async (req: Request, res: Response) => {
    const agentId = req.params.id;
    const currentPrompt = req.query.prompt as string || '';

    const learningSystem = getAgentLearningSystem();
    res.json(success(learningSystem.suggestPromptImprovements(agentId, currentPrompt)));
}));

/**
 * GET /api/agents/:id
 * 시스템 에이전트(general + 켜진 add-on 이 싣는 에이전트) 하나를 조회한다. 없으면 404.
 * 옛 `custom_agents` 표는 쓰는 곳이 없어(0행) 더 이상 읽지 않는다 — 사용자 정의 에이전트는 `/api/users/me/agents`(`user_agents`).
 */
router.get('/:id', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
    const agent = getAgentById(req.params.id);

    if (!agent) {
        return res.status(404).json(notFound('에이전트'));
    }

    res.json(success(agent));
}));

export default router;
