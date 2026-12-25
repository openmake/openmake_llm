/**
 * ============================================================
 * Research Routes - 딥 리서치 세션 관리 API 라우트
 * ============================================================
 *
 * 자율적 다단계 리서치 에이전트의 세션 생성, 스텝 관리,
 * 비동기 실행, 결과 조회를 담당합니다.
 * 인증된 모든 사용자가 접근할 수 있으며, 소유권 기반 접근 제어를 적용합니다.
 *
 * @module routes/research.routes
 * @description
 * - POST   /api/research/sessions                      - 리서치 세션 생성 (인증)
 * - GET    /api/research/sessions                      - 세션 목록 조회 (인증)
 * - GET    /api/research/sessions/:sessionId            - 세션 상세 조회 (스텝 포함)
 * - PUT    /api/research/sessions/:sessionId            - 세션 업데이트
 * - POST   /api/research/sessions/:sessionId/steps      - 리서치 스텝 추가
 * - GET    /api/research/sessions/:sessionId/steps      - 스텝 목록 조회
 * - POST   /api/research/sessions/:sessionId/execute    - 리서치 비동기 실행 (HTTP 202)
 * - DELETE /api/research/sessions/:sessionId            - 세션 삭제
 *
 * @requires requireAuth - JWT 인증 미들웨어
 * @requires DeepResearchService - 딥 리서치 실행 서비스
 * @requires UnifiedDatabase - 리서치 세션/스텝 DB 접근
 */

import { Router, Request, Response } from 'express';
import { createLogger } from '../../utils/logger';
import { because, success, badRequest, notFound } from '../../utils/api-response';
import { asyncHandler } from '../../utils/error-handler';
import { requireAuth } from '../../auth';
import { assertResourceOwnerOrAdmin } from '../../auth/ownership';
import { validate } from '../../middlewares/validation';
import { getUnifiedDatabase } from '../../data/models/unified-database';
import { resolveSessionListScope } from '../../controllers/session.controller';
import { v4 as uuidv4 } from 'uuid';
import { createDeepResearchService } from './service';
import { resolveRoleClientForUser } from '../../services/model-role-resolver';
import { detectLanguage } from '../../chat/language-policy';
import { registerActiveRun, unregisterActiveRun, abortActiveRun } from './active-runs';
import { RESEARCH_DEPTH_LOOPS, RESEARCH_SESSION_LIST_ALL_DEFAULT } from './config';
import { isAdminRole } from '../../data/user-manager';
import {
    createResearchSessionSchema,
    addResearchStepSchema,
    updateResearchSessionSchema,
    executeResearchSchema
} from './schema';

const logger = createLogger('ResearchRoutes');
const router = Router();

// All research endpoints require authentication
router.use(requireAuth);

// ================================================
// 리서치 세션 관리
// ================================================

/**
 * POST /api/research/sessions
 * 리서치 세션 생성
 */
router.post('/sessions', validate(createResearchSessionSchema), asyncHandler(async (req: Request, res: Response) => {
    const { topic, depth } = req.body;

    if (!topic) {
        return res.status(400).json(badRequest('topic은 필수입니다.'));
    }

    const sessionId = uuidv4();
    const db = getUnifiedDatabase();
    await db.createResearchSession({
        id: sessionId,
        userId: String(req.user!.id),
        topic,
        depth
    });

    const session = await db.getResearchSession(sessionId);

    res.status(201).json(success({ session }));
}));

/**
 * GET /api/research/sessions
 * 사용자의 리서치 세션 목록 조회. 관리자 전용 화면(/admin/conversations)은 ?viewAll=true 로
 * 전체 사용자 세션을 옵트인 조회한다(비관리자의 viewAll 은 무시 — session.controller 동일 관용구).
 * 세션 row 는 user_id 를 포함하므로 소유자 식별에 별도 필드가 필요 없다.
 */
router.get('/sessions', asyncHandler(async (req: Request, res: Response) => {
    const limit = parseInt(req.query.limit as string, 10) || 20;

    const db = getUnifiedDatabase();
    const userId = String(req.user!.id);
    const scope = resolveSessionListScope({
        isAdmin: isAdminRole(req.user!.role),
        viewAll: req.query.viewAll === 'true',
        userId,
    });
    const sessions = scope === 'all'
        ? await db.getAllResearchSessions(RESEARCH_SESSION_LIST_ALL_DEFAULT)
        : await db.getUserResearchSessions(userId, limit);

    res.json(success({ sessions, total: sessions.length }));
}));

/**
 * GET /api/research/sessions/:sessionId
 * 리서치 세션 상세 조회 (스텝 포함)
 */
router.get('/sessions/:sessionId', asyncHandler(async (req: Request, res: Response) => {
    const { sessionId } = req.params;

    const db = getUnifiedDatabase();
    const session = await db.getResearchSession(sessionId);

    if (!session) {
        return res.status(404).json(notFound('리서치 세션을 찾을 수 없습니다.', because('RESEARCH_SESSION_NOT_FOUND')));
    }

    assertResourceOwnerOrAdmin(
        String(session.user_id),
        String(req.user!.id),
        req.user!.role || 'user'
    );

    const steps = await db.getResearchSteps(sessionId);

    res.json(success({ session, steps }));
}));

/**
 * PUT /api/research/sessions/:sessionId
 * 리서치 세션 업데이트
 */
router.put('/sessions/:sessionId', validate(updateResearchSessionSchema), asyncHandler(async (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const { status, progress, summary, keyFindings, sources } = req.body;

    const db = getUnifiedDatabase();
    const session = await db.getResearchSession(sessionId);

    if (!session) {
        return res.status(404).json(notFound('리서치 세션을 찾을 수 없습니다.', because('RESEARCH_SESSION_NOT_FOUND')));
    }

    assertResourceOwnerOrAdmin(
        String(session.user_id),
        String(req.user!.id),
        req.user!.role || 'user'
    );

    await db.updateResearchSession(sessionId, {
        status,
        progress,
        summary,
        keyFindings,
        sources
    });

    const updated = await db.getResearchSession(sessionId);

    res.json(success({ session: updated }));
}));

/**
 * POST /api/research/sessions/:sessionId/steps
 * 리서치 스텝 추가
 */
router.post('/sessions/:sessionId/steps', validate(addResearchStepSchema), asyncHandler(async (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const { stepNumber, stepType, query, result, sources, status } = req.body;

    if (!stepNumber || !stepType) {
        return res.status(400).json(badRequest('stepNumber와 stepType은 필수입니다.'));
    }

    const db = getUnifiedDatabase();
    const session = await db.getResearchSession(sessionId);

    if (!session) {
        return res.status(404).json(notFound('리서치 세션을 찾을 수 없습니다.', because('RESEARCH_SESSION_NOT_FOUND')));
    }

    assertResourceOwnerOrAdmin(
        String(session.user_id),
        String(req.user!.id),
        req.user!.role || 'user'
    );

    await db.addResearchStep({
        sessionId,
        stepNumber,
        stepType,
        query,
        result,
        sources,
        status
    });

    const steps = await db.getResearchSteps(sessionId);

    res.status(201).json(success({ steps }));
}));

/**
 * GET /api/research/sessions/:sessionId/steps
 * 리서치 스텝 목록 조회
 */
router.get('/sessions/:sessionId/steps', asyncHandler(async (req: Request, res: Response) => {
    const { sessionId } = req.params;

    const db = getUnifiedDatabase();
    const session = await db.getResearchSession(sessionId);

    if (!session) {
        return res.status(404).json(notFound('리서치 세션을 찾을 수 없습니다.', because('RESEARCH_SESSION_NOT_FOUND')));
    }

    assertResourceOwnerOrAdmin(
        String(session.user_id),
        String(req.user!.id),
        req.user!.role || 'user'
    );

    const steps = await db.getResearchSteps(sessionId);

    res.json(success({ steps, total: steps.length }));
}));

/**
 * POST /api/research/sessions/:sessionId/execute
 * 리서치 실행 (비동기)
 */
router.post('/sessions/:sessionId/execute', validate(executeResearchSchema), asyncHandler(async (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const { maxLoops } = req.body;

    const db = getUnifiedDatabase();
    const session = await db.getResearchSession(sessionId);

    if (!session) {
        return res.status(404).json(notFound('리서치 세션을 찾을 수 없습니다.', because('RESEARCH_SESSION_NOT_FOUND')));
    }

    assertResourceOwnerOrAdmin(
        String(session.user_id),
        String(req.user!.id),
        req.user!.role || 'user'
    );

    if (session.status === 'running') {
        return res.status(400).json(badRequest('이미 실행 중인 리서치입니다.', because('RESEARCH_ALREADY_RUNNING')));
    }

    if (session.status === 'completed') {
        return res.status(400).json(badRequest('이미 완료된 리서치입니다. 새 세션을 생성하세요.'));
    }

    // depth에 따른 maxLoops 기본값 설정
    const loops = maxLoops || RESEARCH_DEPTH_LOOPS[session.depth] || RESEARCH_DEPTH_LOOPS.standard;

    // 서비스 생성 및 비동기 실행 — 'research' role 해석 클라이언트 주입
    // (사용자 매핑 → 전역 env → 로컬 default, 외부 매핑은 BYOK 키로 직결)
    const language = detectLanguage(session.topic).language;
    const resolved = await resolveRoleClientForUser('research', String(req.user!.id));
    const service = createDeepResearchService(
        { maxLoops: loops, language, userId: String(req.user!.id), userRole: 'user' },
        resolved.client,
    );

    // 백그라운드 실행 (응답은 즉시 반환). abort 는 레지스트리로 배선 — cancel/DELETE 가 중단한다.
    const controller = registerActiveRun(sessionId);
    service.executeResearch(sessionId, session.topic, undefined, controller.signal)
        .catch((error) => {
            logger.error(`[ResearchRoutes] 리서치 실행 실패: ${error}`);
        })
        .finally(() => unregisterActiveRun(sessionId, controller));

    logger.info(`[ResearchRoutes] 리서치 실행 시작: ${sessionId}`);

    res.status(202).json(success({
        message: '리서치가 시작되었습니다.',
        sessionId,
        topic: session.topic,
        depth: session.depth,
        maxLoops: loops,
    }));
}));

/**
 * POST /api/research/sessions/:sessionId/cancel
 * 실행 중인 리서치 중단 (이 프로세스에서 실행 중일 때만 유효)
 */
router.post('/sessions/:sessionId/cancel', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const db = getUnifiedDatabase();
    const session = await db.getResearchSession(sessionId);
    if (!session) {
        return res.status(404).json(notFound('리서치 세션을 찾을 수 없습니다.', because('RESEARCH_SESSION_NOT_FOUND')));
    }
    assertResourceOwnerOrAdmin(String(session.user_id), String(req.user!.id), req.user!.role || 'user');

    const aborted = abortActiveRun(sessionId);
    if (!aborted) {
        return res.status(409).json(badRequest('이 프로세스에서 실행 중인 리서치가 아닙니다.'));
    }
    logger.info(`[ResearchRoutes] 리서치 중단 요청: ${sessionId}`);
    res.json(success({ message: '리서치 중단을 요청했습니다.', sessionId }));
}));

/**
 * DELETE /api/research/sessions/:sessionId
 * 리서치 세션 삭제 (실행 중이면 먼저 중단)
 */
router.delete('/sessions/:sessionId', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const { sessionId } = req.params;

    const db = getUnifiedDatabase();
    const session = await db.getResearchSession(sessionId);

    if (!session) {
        return res.status(404).json(notFound('리서치 세션을 찾을 수 없습니다.', because('RESEARCH_SESSION_NOT_FOUND')));
    }

    assertResourceOwnerOrAdmin(
        String(session.user_id),
        String(req.user!.id),
        req.user!.role || 'user'
    );

    abortActiveRun(sessionId);
    await db.deleteResearchSession(sessionId);

    res.json(success({ message: '리서치 세션이 삭제되었습니다.' }));
}));

export default router;
