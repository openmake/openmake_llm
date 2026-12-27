/**
 * ============================================================
 * Skills Routes - 에이전트 스킬 CRUD API 라우트
 * ============================================================
 *
 * 에이전트 스킬의 생성, 수정, 삭제, 검색, 연결 관리를 담당하는
 * REST API 라우트입니다. agents.routes.ts에서 분리되었습니다.
 *
 * @module routes/skills.routes
 * @description
 * - GET    /api/agents/skills/categories  - 카테고리 목록
 * - GET    /api/agents/skills             - 스킬 검색/필터/페이지네이션
 * - POST   /api/agents/skills             - 스킬 생성
 * - PUT    /api/agents/skills/:skillId    - 스킬 수정 (소유권 검증)
 * - DELETE /api/agents/skills/:skillId    - 스킬 삭제 (소유권 검증)
 * - GET    /api/agents/skills/:skillId/export - SKILL.md 내보내기
 *
 * @requires requireAuth - JWT 인증 미들웨어
 * @requires asyncHandler - async 에러 캐처 래퍼
 * @requires validate/validateQuery - Zod 스키마 검증 미들웨어
 */

import { Router, Request, Response } from 'express';
import { createLogger } from '../../../utils/logger';
import { because, success, notFound, unauthorized, forbidden } from '../../../utils/api-response';
import { asyncHandler } from '../../../utils/error-handler';
import { getSkillManager } from '../skill-manager';
import { forViewer } from '../data/skill-authz';
import { getUnifiedDatabase } from '../../../data/models/unified-database';
import { requireAuth } from '../../../auth';
import { assertResourceOwnerOrAdmin } from '../../../auth/ownership';
import { exportSkill } from './skills-export';
import { listSkillRevisions, restoreSkillRevision } from '../skill-revisions';
import { validate, validateQuery, validateWithSecurity } from '../../../middlewares/validation';
import {
    createSkillSchema,
    updateSkillSchema,
    searchSkillsQuerySchema,
    autoCreateSkillSchema,
} from '../../../schemas/skills.schema';
import { SkillCreatorService } from '../skill-creator';
import { LLMClient } from '../../../llm/client';
import { SKILL_CREATOR } from '../../../config/constants';
import { RL_SKILL_CREATE, RL_SKILL_CREATE_SHORT } from '../../../config/rate-limits';
import rateLimit from 'express-rate-limit';
import { retryAfterOf } from '../../../runtime-ports/request-auth';
import { skillCreateKeyGen } from './skills-route-helpers';

// ────────────────────────────────────────────────────────────────────
// Skill Creator Rate Limiters (월간 quota + 시간당 burst, 역할별 차등 — 남용 방지)
// ────────────────────────────────────────────────────────────────────
type SkillRole = 'user' | 'admin';

function resolveSkillRole(req: Request): SkillRole {
    return isAdminRole(req.user?.role) ? 'admin' : 'user';
}

const skillCreateMonthlyLimiter = rateLimit({
    windowMs: RL_SKILL_CREATE.windowMs,
    limit: (req: Request): number => RL_SKILL_CREATE.limits[resolveSkillRole(req)],
    keyGenerator: skillCreateKeyGen('skill-create'),
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req: Request, res: Response): void => {
        res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: '월간 스킬 생성 한도를 초과했습니다.', details: because('SKILL_MONTHLY_LIMIT', retryAfterOf(res)) } });
    },
    skipFailedRequests: true,  // LLM 실패 시 quota 차감 안 함
});

const skillCreateBurstLimiter = rateLimit({
    windowMs: RL_SKILL_CREATE_SHORT.windowMs,
    limit: (req: Request): number => RL_SKILL_CREATE_SHORT.limits[resolveSkillRole(req)],
    keyGenerator: skillCreateKeyGen('skill-create-burst'),
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req: Request, res: Response): void => {
        res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: '단시간 내 너무 많은 요청 (burst). 잠시 후 다시 시도하세요.', details: because('TOO_MANY_REQUESTS', retryAfterOf(res)) } });
    },
    skipFailedRequests: true,
});

const logger = createLogger('SkillsRoutes');
const router = Router();

// Draft 워크플로 (GET /drafts, POST /:skillId/approve|reject) sub-router
import skillsDraftsRouter from './skills-drafts.routes';
router.use('/', skillsDraftsRouter);

// 사용자 개인 스킬 할당 (GET /user-assigned, POST/DELETE /:skillId/user-assign)
import skillsUserAssignRouter from './skills-user-assign.routes';
import { isAdminRole } from '../../../data/user-manager';
router.use('/', skillsUserAssignRouter);

// ================================================
// 스킬 카테고리
// ================================================

/**
 * GET /api/agents/skills/categories
 * 사용 가능한 카테고리 목록
 */
router.get('/categories', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const repo = await getSkillManager().getRepository();
    const categories = await repo.getCategories();
    res.json(success(categories));
}));

// ================================================
// 스킬 검색/목록
// ================================================

/**
 * GET /api/agents/skills
 * 스킬 검색/필터/페이지네이션. `command` 는 채팅의 `/이름` 이 겹치는 스킬에만 있다
 * Query params: search, category, isPublic, sortBy, limit, offset
 */
router.get('/', requireAuth, validateQuery(searchSkillsQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    const userId = (req.user && 'userId' in req.user ? (req.user as { userId: string }).userId : req.user?.id?.toString());
    const query = req.query as Record<string, unknown>;

    // 명령을 못 구해도 목록은 준다 — 화면은 이름에서 명령을 만든다
    const commands = await getSkillManager().listCommands(userId).catch((e: unknown): Map<string, string> => {
        logger.warn(`겹치는 명령을 가르지 못함: ${e instanceof Error ? e.message : String(e)}`);
        return new Map();
    });
    const search = query.search ? String(query.search) : undefined;
    const typed = search?.toLowerCase();

    const result = await getSkillManager().searchSkills({
        userId,
        search,
        // 가른 명령에는 이름에 없는 글자(플러그인 이름·id)가 든다 — 자동 완성에서 치는 동안에도 찾게 한다
        orIds: typed ? [...commands].filter(([, command]) => command.startsWith(typed)).map(([id]) => id) : undefined,
        category: query.category ? String(query.category) : undefined,
        isPublic: query.isPublic as boolean | undefined,
        sortBy: query.sortBy as 'newest' | 'name' | 'category' | 'updated' | undefined,
        limit: query.limit != null ? Number(query.limit) : undefined,
        offset: query.offset != null ? Number(query.offset) : undefined,
    });
    const actor = { userId: userId ?? '', userRole: req.user?.role || 'user' };
    res.json(success({ ...result, skills: result.skills.map((s) => ({ ...forViewer(s, actor), command: commands.get(s.id) })) }));
}));

// ================================================
// 스킬 CRUD
// ================================================

/**
 * POST /api/agents/skills
 * 스킬 생성
 */
router.post('/', requireAuth, validateWithSecurity(createSkillSchema, { preserveFormattingFields: ['content'] }), asyncHandler(async (req: Request, res: Response) => {
    const userId = (req.user && 'userId' in req.user ? (req.user as { userId: string }).userId : req.user?.id?.toString());
    const { name, description, content, category, isPublic } = req.body;

    const skill = await getSkillManager().createSkill({
        name,
        description,
        content,
        category,
        isPublic,
        createdBy: userId,
    });

    res.status(201).json(success(skill));
}));

// ================================================
// AI 자동 생성 (Skill Creator Phase 1)
// ================================================

/**
 * POST /api/agents/skills/auto-create
 *
 * 자연어 purpose 를 받아 LLM 으로 스킬 매니페스트 생성 → status='draft' 저장.
 * 동일 promptHash 24h 내 재요청은 dedupe 되어 기존 draft 반환.
 *
 * 응답 형식 — Accept 헤더로 분기:
 *   - `Accept: text/event-stream` → SSE 스트림 (heartbeat + 최종 result event)
 *       LLM 호출이 60~120s 걸리는 동안 proxy idle timeout 방어. 클라이언트는
 *       progress 이벤트로 UX 표시 가능.
 *   - 그 외 (default JSON) → 기존 blocking REST 응답 (호환 유지)
 */
router.post('/auto-create', requireAuth, skillCreateMonthlyLimiter, skillCreateBurstLimiter, validate(autoCreateSkillSchema), asyncHandler(async (req: Request, res: Response) => {
    // Feature flag gate — 빠른 disable (env 변경 후 재시작) 가능
    if (!SKILL_CREATOR.enabled) {
        res.status(503).json({ success: false, error: { code: 'FEATURE_DISABLED', message: 'Skill Creator 기능이 비활성화 상태입니다.' } });
        return;
    }
    const userId = (req.user && 'userId' in req.user ? (req.user as { userId: string }).userId : req.user?.id?.toString());
    if (!userId) {
        res.status(401).json(unauthorized('인증 필요'));
        return;
    }
    const isAdmin = isAdminRole(req.user?.role);
    if (!SKILL_CREATOR.userTierEnabled && !isAdmin) {
        res.status(503).json({ success: false, error: { code: 'FEATURE_ADMIN_ONLY', message: '현재 admin 만 사용 가능합니다.' } });
        return;
    }
    const { purpose, target, category, examples, hints } = req.body;

    const service = new SkillCreatorService({
        pool: getUnifiedDatabase().getPool(),
        llmClientFactory: (model: string) => new LLMClient(model ? { model } : {}),
    });

    const wantsSSE = (req.headers.accept || '').includes('text/event-stream');

    if (wantsSSE) {
        // SSE 모드: heartbeat 로 connection 유지 + 최종 결과는 'result' event
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');  // nginx 버퍼링 비활성
        res.flushHeaders?.();

        // 5s 마다 SSE 주석 라인 (heartbeat) — proxy idle timeout 차단
        const heartbeat = setInterval(() => {
            try { res.write(`: heartbeat ${Date.now()}\n\n`); } catch { /* noop */ }
        }, 5_000);
        // 시작 이벤트 — frontend 가 "생성 중..." UX 띄울 수 있게
        res.write(`event: progress\ndata: ${JSON.stringify({ phase: 'llm_call_started', ts: Date.now() })}\n\n`);

        try {
            const result = await service.create({ userId, isAdmin, purpose, target, category, examples, hints });
            clearInterval(heartbeat);
            logger.info(`auto-create draft (SSE): ${result.skillId} (user=${userId}, deduped=${result.deduped})`);
            res.write(`event: result\ndata: ${JSON.stringify({ success: true, status: result.deduped ? 200 : 201, data: result })}\n\n`);
            res.end();
        } catch (e) {
            clearInterval(heartbeat);
            const msg = e instanceof Error ? e.message : String(e);
            const code = msg.startsWith('DRAFT_LIMIT_EXCEEDED') ? 'DRAFT_LIMIT_EXCEEDED'
                : msg.startsWith('LLM_PARSE_FAIL') ? 'LLM_PARSE_FAIL'
                : 'INTERNAL_ERROR';
            const httpStatus = code === 'DRAFT_LIMIT_EXCEEDED' ? 429 : code === 'LLM_PARSE_FAIL' ? 502 : 500;
            res.write(`event: error\ndata: ${JSON.stringify({ success: false, status: httpStatus, error: { code, message: msg } })}\n\n`);
            res.end();
        }
        return;
    }

    // JSON 모드 (기존 동작 — 호환 유지)
    try {
        const result = await service.create({
            userId,
            isAdmin,
            purpose,
            target,
            category,
            examples,
            hints,
            // user-fallback 모델: 환경변수가 비어있을 때 사용자 채팅 기본 모델로 보낼 수 있음 — 본 단계는 SKILL_AUTHOR_MODEL 또는 LLM_DEFAULT_MODEL fallback
        });
        logger.info(`auto-create draft: ${result.skillId} (user=${userId}, deduped=${result.deduped})`);
        res.status(result.deduped ? 200 : 201).json(success(result));
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.startsWith('DRAFT_LIMIT_EXCEEDED')) {
            res.status(429).json({ error: msg });
            return;
        }
        if (msg.startsWith('LLM_PARSE_FAIL')) {
            res.status(502).json({ error: 'LLM_PARSE_FAIL', detail: msg });
            return;
        }
        res.status(500).json({ error: msg });
    }
}));

/**
 * POST /api/agents/skills/:skillId/rewrite-proposal
 *
 * 설치 시 적응 Phase 3 — 외부 생태계 스킬 본문을 이 환경 문맥으로 다듬는 **제안** 생성.
 * 저장하지 않는다: 원문과 제안을 함께 돌려주고, 사용자가 승인 화면에서 diff 를 확인한 뒤
 * 기존 `PUT /:skillId` 로 적용한다 (LLM 재작성의 자동 적용 금지 — C형 후단 판정).
 * 실패·무변경은 200 + proposal:null (fail-open). 소유자·관리자만(시스템 스킬은 관리자만) — 적용(PUT)과 같은 범위다.
 */
router.post('/:skillId/rewrite-proposal', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    // 결과를 적용할 수 있는 사람만 — 응답에 원문이 실리고(비공개 시스템 스킬·승인 전 초안 포함) 운영자 모델을 부른다
    const ctx = await loadEditableSkill(req, res, { adminForSystem: true });
    if (!ctx) return;
    const { skill, actor } = ctx;

    const { proposeSkillRewrite } = await import('../../../agents/git-ingest/skill-rewriter');
    const { buildUnifiedDiff, diffStats } = await import('../../../utils/unified-diff');
    const model = SKILL_CREATOR.authorModel;
    const proposal = await proposeSkillRewrite(
        new LLMClient(model ? { model } : {}),
        { name: skill.name, content: skill.content, model: model || 'default' },
    );

    logger.info(`rewrite-proposal: ${skill.id} → ${proposal ? '제안 있음' : '변경 없음'} (user=${actor.userId})`);
    res.json(success({
        skillId: skill.id,
        name: skill.name,
        original: skill.content,
        proposal: proposal
            ? {
                content: proposal.content,
                summary: proposal.summary,
                model: proposal.model,
                // 프론트 DiffView(chat/diff-view.tsx)가 그대로 렌더하는 통합 diff 포맷
                diff: buildUnifiedDiff(skill.content, proposal.content, skill.name),
                stats: diffStats(skill.content, proposal.content),
            }
            : null,
    }));
}));

/**
 * 수정 계열 라우트 공통 — 스킬을 찾고 소유권을 본다. 응답을 이미 보냈으면 null.
 * 사용자 스킬은 소유자·관리자만. 시스템 스킬(createdBy=null)의 수정·삭제는 repo 계층이 관리자로 한정하고
 * (assertSkillMutationAllowed), 읽기 전용 라우트는 adminForSystem 으로 여기서 막는다.
 */
async function loadEditableSkill(req: Request, res: Response, opts: { adminForSystem?: boolean } = {}) {
    const userId = String(req.user && 'userId' in req.user ? (req.user as { userId: string }).userId : req.user?.id?.toString());
    const role = req.user?.role || 'user';
    const skill = await getSkillManager().getSkillById(req.params.skillId as string);
    if (!skill) { res.status(404).json(notFound('스킬')); return null; }
    if (skill.createdBy) assertResourceOwnerOrAdmin(String(skill.createdBy), userId, role);
    else if (opts.adminForSystem && !isAdminRole(role)) { res.status(403).json(forbidden('시스템 스킬은 관리자만 볼 수 있습니다')); return null; }
    return { skill, actor: { userId, userRole: role } };
}

/** PUT /api/agents/skills/:skillId — 스킬 수정 (소유권 검증, 수정 직전 내용은 이력으로 남는다) */
router.put('/:skillId', requireAuth, validateWithSecurity(updateSkillSchema, { preserveFormattingFields: ['content'] }), asyncHandler(async (req: Request, res: Response) => {
    const ctx = await loadEditableSkill(req, res);
    if (!ctx) return;
    const { name, description, content, category, isPublic } = req.body;
    const updated = await getSkillManager().updateSkill(ctx.skill.id, { name, description, content, category, isPublic }, ctx.actor);
    if (!updated) { res.status(404).json(notFound('스킬')); return; }
    res.json(success(updated));
}));

/** DELETE /api/agents/skills/:skillId — 스킬 삭제 (소유권 검증) */
router.delete('/:skillId', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const ctx = await loadEditableSkill(req, res);
    if (!ctx) return;
    const deleted = await getSkillManager().deleteSkill(ctx.skill.id, ctx.actor);
    if (!deleted) { res.status(404).json(notFound('스킬')); return; }
    res.json(success({ deleted: true }));
}));

/** GET /api/agents/skills/:skillId/revisions — 이전 버전 목록(최신순, 수정 직전 내용) */
router.get('/:skillId/revisions', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const ctx = await loadEditableSkill(req, res, { adminForSystem: true });
    if (!ctx) return;
    res.json(success({ revisions: await listSkillRevisions(ctx.skill.id) }));
}));

/** POST /api/agents/skills/:skillId/revisions/:revisionId/restore — 그 내용으로 다시 수정(지금 내용은 이력에 남는다) */
router.post('/:skillId/revisions/:revisionId/restore', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const ctx = await loadEditableSkill(req, res);
    if (!ctx) return;
    const restored = await restoreSkillRevision(ctx.skill.id, req.params.revisionId as string, ctx.actor);
    if (!restored) { res.status(404).json(notFound('이전 버전')); return; }
    res.json(success(restored));
}));

// ================================================
// 스킬 내보내기
// ================================================

/** GET /api/agents/skills/:skillId/export — 본문은 skills-export.ts (600줄 가드로 분리) */
router.get('/:skillId/export', requireAuth, asyncHandler(exportSkill));

export default router;
