/**
 * ============================================================
 * Agent Routes - AI 에이전트 관리 API 라우트
 * ============================================================
 *
 * 시스템/커스텀 에이전트 CRUD, RLHF 피드백 수집, 품질 분석(관리자), A/B 테스트(관리자)를 담당하는 REST API입니다.
 * 스킬 CRUD 와 에이전트-스킬 연결 라우트는 skill-runtime add-on 으로 분리되었습니다 (2026-09-19).
 *
 * @module routes/agents.routes
 */

import { Router, Request, Response } from 'express';
import { getAllAgents, getAgentById, getAgentCategories, getAgentStats } from '../agents';
import { getAgentLearningSystem } from '../agents/learning';
import { getCustomAgentBuilder } from '../agents/custom-builder';
import { success, notFound } from '../utils/api-response';
import { asyncHandler } from '../utils/error-handler';
import { requireAuth, requireAdmin, optionalAuth } from '../auth';
import { validate } from '../middlewares/validation';
import {
    agentFeedbackSchema,
    abTestStartSchema
} from '../schemas/agents.schema';
import { isAdminRole } from '../data/user-manager';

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

// ================================================
// A/B 테스트
// ================================================

/**
 * POST /api/agents/abtest/start
 * A/B 테스트 시작 (관리자)
 */
router.post('/abtest/start', requireAuth, requireAdmin, validate(abTestStartSchema), asyncHandler(async (req: Request, res: Response) => {
    const { agentA, agentB } = req.body;

    const customBuilder = getCustomAgentBuilder();
    const test = customBuilder.startABTest(agentA, agentB);

    res.status(201).json(success(test));
}));

/**
 * GET /api/agents/abtest
 * A/B 테스트 목록 (관리자)
 */
router.get('/abtest', requireAuth, requireAdmin, asyncHandler(async (req: Request, res: Response) => {
    const customBuilder = getCustomAgentBuilder();
    res.json(success(customBuilder.getAllABTests()));
}));

/**
 * GET /api/agents/abtest/:testId
 * A/B 테스트 결과 조회 (관리자)
 */
router.get('/abtest/:testId', requireAuth, requireAdmin, asyncHandler(async (req: Request, res: Response) => {
    const testId = req.params.testId;
    const customBuilder = getCustomAgentBuilder();
    const result = customBuilder.getABTestResult(testId);

    if (!result) {
        return res.status(404).json(notFound('테스트'));
    }

    res.json(success(result));
}));


/**
 * GET /api/agents/:id
 * 특정 에이전트 조회 — 소유자가 있는 커스텀 에이전트는 소유자·관리자만 (인증 보강, 2026-11-07 점검)
 */
router.get('/:id', optionalAuth, asyncHandler(async (req: Request, res: Response) => {
    const agentId = req.params.id;

    // 시스템 에이전트 먼저 확인
    let agent = getAgentById(agentId);

    // 없으면 커스텀 에이전트 확인
    if (!agent) {
        const customBuilder = getCustomAgentBuilder();
        const customAgent = customBuilder.getCustomAgent(agentId);
        const requesterId = (req.user && 'userId' in req.user ? (req.user as { userId: string }).userId : req.user?.id?.toString());
        const canView = !customAgent?.createdBy
            || customAgent.createdBy === requesterId
            || isAdminRole(req.user?.role);
        if (customAgent && canView) {
            agent = {
                id: customAgent.id,
                name: customAgent.name,
                description: customAgent.description,
                keywords: customAgent.keywords,
                emoji: customAgent.emoji || '🤖',
                category: customAgent.category
            };
        }
    }

    if (!agent) {
        return res.status(404).json(notFound('에이전트'));
    }

    res.json(success(agent));
}));

export default router;
