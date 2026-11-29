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
import { unauthorized } from '../utils/api-response';
import { validate } from '../middlewares/validation';
import {
    agentFeedbackSchema,
    abTestStartSchema
} from '../schemas/agents.schema';
import { importAgentFromGitSchema } from '../schemas/agent-ingest.schema';
import { AgentIngestService } from '../agents/git-ingest/agent-ingest-service';
import { EXTENSION_SOURCE_BLOCKED_CODE } from '../errors/extension-source-blocked.error';
import { GitFetcher } from '../agents/git-ingest/git-fetcher';
import { CustomAgentRepository } from '../data/repositories/custom-agent-repository';
import { AGENT_CREATOR } from '../config/constants';
import { LLMClient } from '../llm/client';
import { getUnifiedDatabase } from '../data/models/unified-database';
import { isAdminRole } from '../data/user-manager';

const router = Router();

// ================================================
// 에이전트 조회
// ================================================

/**
 * GET /api/agents
 * 전체 에이전트 목록 — 시스템 에이전트(general + 켜진 add-on 이 싣는 에이전트)만.
 * (2026-05-26: CustomAgentBuilder 제거. draft 목록은 /custom/drafts 사용)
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
// 커스텀 에이전트 CRUD 제거 (2026-05-26)
// CustomAgentBuilder 가 my-agents 도입으로 dead 가 되어 라우트 일괄 제거:
//   - GET /custom, /custom/list  → /custom/drafts 가 대체
//   - POST /custom               → 본인 페르소나는 POST /api/users/me/agents 사용
//   - POST /custom/:id/clone     → 미사용
//   - PUT  /custom/:id           → 미사용
//   - DELETE /custom/:id         → POST /custom/:id/reject (status=archived) 가 대체
// Phase 3 Git URL Ingest 워크플로 (/custom/drafts, /custom/import-from-git,
// /custom/:id/approve, /custom/:id/reject) 는 별도 — 본 파일 하단 유지.
// ================================================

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

// ================================================
// Phase 3 — Git URL → Agent ingest (draft 워크플로)
// ================================================

function mapAgentIngestErrorToStatus(code: string): number {
    if (code === EXTENSION_SOURCE_BLOCKED_CODE) return 403;   // 확장 원본 정책(M2)
    switch (code) {
        case 'INVALID_GIT_URL': case 'INVALID_REF': case 'INVALID_AGENT_MANIFEST': case 'INVALID_AGENT_TYPE': return 400;
        case 'REPO_NOT_FOUND': return 404;
        case 'NO_AGENT_FOUND': return 422;
        case 'GITHUB_RATE_LIMITED': case 'DRAFT_LIMIT_EXCEEDED': return 429;
        case 'FILE_TOO_LARGE': case 'UPSTREAM_FETCH_FAIL': return 502;
        default: return 500;
    }
}

/**
 * POST /api/agents/custom/import-from-git
 *
 * GitHub URL 에서 AGENT.md 매니페스트를 fetch → validate → chained skill
 * ingest → ConventionChecker → custom_agents INSERT (status='draft').
 *
 * Accept: text/event-stream → SSE / 그 외 → JSON.
 */
router.post('/custom/import-from-git', requireAuth, validate(importAgentFromGitSchema), asyncHandler(async (req: Request, res: Response) => {
    if (!AGENT_CREATOR.enabled || !AGENT_CREATOR.gitIngestEnabled) {
        res.status(503).json({ success: false, error: { code: 'FEATURE_DISABLED' } });
        return;
    }
    const userId = (req.user && 'userId' in req.user ? (req.user as { userId: string }).userId : req.user?.id?.toString());
    if (!userId) { res.status(401).json(unauthorized('인증 필요')); return; }
    const isAdmin = isAdminRole(req.user?.role);
    if (!AGENT_CREATOR.userTierEnabled && !isAdmin) {
        res.status(503).json({ success: false, error: { code: 'FEATURE_ADMIN_ONLY' } });
        return;
    }
    const { gitUrl, gitRef, gitPath, accessToken, category } = req.body;
    const service = new AgentIngestService({
        pool: getUnifiedDatabase().getPool(),
        llmClientFactory: (model: string) => new LLMClient(model ? { model } : {}),
        fetcherFactory: (opts) => new GitFetcher({ accessToken: opts.accessToken }),
    });

    const wantsSSE = (req.headers.accept || '').includes('text/event-stream');
    if (wantsSSE) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();
        const heartbeat = setInterval(() => { try { res.write(`: heartbeat ${Date.now()}\n\n`); } catch { /* noop */ } }, 5_000);
        res.write(`event: progress\ndata: ${JSON.stringify({ phase: 'fetch_started', ts: Date.now() })}\n\n`);
        try {
            const result = await service.import({ userId, isAdmin, gitUrl, gitRef, gitPath, accessToken, category });
            clearInterval(heartbeat);
            const ok = ('selectionRequired' in result && result.selectionRequired) || ('deduped' in result && result.deduped) ? 200 : 201;
            res.write(`event: result\ndata: ${JSON.stringify({ success: true, status: ok, data: result })}\n\n`);
            res.end();
        } catch (e) {
            clearInterval(heartbeat);
            const msg = e instanceof Error ? e.message : String(e);
            const code = msg.split(':')[0];
            const httpStatus = mapAgentIngestErrorToStatus(code);
            res.write(`event: error\ndata: ${JSON.stringify({ success: false, status: httpStatus, error: { code, message: msg } })}\n\n`);
            res.end();
        }
        return;
    }
    try {
        const result = await service.import({ userId, isAdmin, gitUrl, gitRef, gitPath, accessToken, category });
        const ok = ('selectionRequired' in result && result.selectionRequired) || ('deduped' in result && result.deduped) ? 200 : 201;
        res.status(ok).json(success(result));
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const code = msg.split(':')[0];
        const httpStatus = mapAgentIngestErrorToStatus(code);
        res.status(httpStatus).json({ success: false, error: { code, message: msg } });
    }
}));

/**
 * GET /api/agents/custom/drafts — 본인 draft agent 목록 (admin 은 target=all 가능)
 */
router.get('/custom/drafts', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const userId = (req.user && 'userId' in req.user ? (req.user as { userId: string }).userId : req.user?.id?.toString());
    if (!userId) { res.status(401).json(unauthorized('인증 필요')); return; }
    const isAdmin = isAdminRole(req.user?.role);
    const target = String(req.query.target ?? 'user') as 'user' | 'system' | 'all';
    if ((target === 'system' || target === 'all') && !isAdmin) {
        res.status(403).json({ error: 'ADMIN_REQUIRED', detail: `target=${target} 는 관리자 전용` });
        return;
    }
    const repo = new CustomAgentRepository(getUnifiedDatabase().getPool());
    const result = await repo.listDrafts({
        target,
        userId: target === 'user' ? userId : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        offset: req.query.offset ? Number(req.query.offset) : undefined,
    });
    res.json(success(result));
}));

/**
 * POST /api/agents/custom/:agentId/approve — draft → active (enabled=true)
 */
router.post('/custom/:agentId/approve', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const { agentId } = req.params;
    const userId = (req.user && 'userId' in req.user ? (req.user as { userId: string }).userId : req.user?.id?.toString());
    if (!userId) { res.status(401).json(unauthorized('인증 필요')); return; }
    const repo = new CustomAgentRepository(getUnifiedDatabase().getPool());
    const existing = await repo.getById(agentId);
    if (!existing) { res.status(404).json(notFound('agent')); return; }
    if (existing.status !== 'draft') {
        res.status(409).json({ error: 'NOT_DRAFT', detail: `현재 status=${existing.status}` });
        return;
    }
    try {
        const updated = await repo.updateStatus(agentId, 'active', { userId, userRole: req.user?.role || 'user' });
        res.json(success(updated));
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes('ADMIN_REQUIRED') || msg.includes('소유자')) {
            res.status(403).json({ error: 'FORBIDDEN', detail: msg });
            return;
        }
        res.status(500).json({ error: msg });
    }
}));

/**
 * POST /api/agents/custom/:agentId/reject — draft → archived
 */
router.post('/custom/:agentId/reject', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const { agentId } = req.params;
    const userId = (req.user && 'userId' in req.user ? (req.user as { userId: string }).userId : req.user?.id?.toString());
    if (!userId) { res.status(401).json(unauthorized('인증 필요')); return; }
    const repo = new CustomAgentRepository(getUnifiedDatabase().getPool());
    const existing = await repo.getById(agentId);
    if (!existing) { res.status(404).json(notFound('agent')); return; }
    if (existing.status !== 'draft') {
        res.status(409).json({ error: 'NOT_DRAFT', detail: `현재 status=${existing.status}` });
        return;
    }
    try {
        const updated = await repo.updateStatus(agentId, 'archived', { userId, userRole: req.user?.role || 'user' });
        res.json(success(updated));
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes('ADMIN_REQUIRED') || msg.includes('소유자')) {
            res.status(403).json({ error: 'FORBIDDEN', detail: msg });
            return;
        }
        res.status(500).json({ error: msg });
    }
}));

export default router;
