/**
 * 설치 API — 주소를 계획으로 바꾸고, 사람이 확인한 계획을 적용한다.
 *
 *   POST   /api/install/plans                  — 계획 만들기(주소 | 카탈로그 원본 | 설치된 확장 | 카탈로그 항목 | 올린 스킬 파일). 후보가 여럿이면 choices
 *   GET    /api/install/plans/:id              — 계획 또는 적용 결과 + 연결 상태
 *   GET    /api/install/plans/:id/component    — 구성요소 하나의 내용(?componentId=)
 *   POST   /api/install/plans/:id/apply        — 고른 구성요소와 입력 값으로 설치
 *   POST   /api/install/plans/:id/reconnect    — 연결 다시 시도
 *   DELETE /api/install/plans/:id              — 확인하지 않은 계획 버리기
 *
 * 만든 사람만 자기 계획을 본다. 거절은 도메인 오류를 던져 공통 오류 처리기가 상태 코드로 바꾼다.
 *
 * @module routes/install.routes
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware';
import { INSTALL_ADDRESS_MAX_CHARS, INSTALL_INPUT_MAX_CHARS } from '../config/install';
import { RL_INSTALL } from '../config/rate-limits';
import { isAdminRole } from '../data/user-manager';
import { InstallInputMissingError } from '../errors/install.error';
import { InstallService } from '../install/service';
import type { StoredInstallPlan } from '../install/plan-repository';
import { appliedSummary, componentContent, createdPlanView, planSummary } from '../install/view';
import type { McpServerConnection } from '../runtime-ports/tool-runtime';
import { createAdvancedRateLimiter } from '../middlewares/rate-limiters';
import { validateWithSecurity } from '../middlewares/validation';
import { requestUserId } from '../services/extensions/public-view';
import { error as apiError, success, unauthorized } from '../utils/api-response';
import { asyncHandler } from '../utils/error-handler';

const createSchema = z.object({
    address: z.string().min(1).max(INSTALL_ADDRESS_MAX_CHARS).optional(),
    catalogId: z.string().min(1).max(120).optional(),
    /** 카탈로그 원본 안의 플러그인 이름 — choice 와 같다 */
    plugin: z.string().max(300).optional(),
    extensionId: z.string().min(1).max(120).optional(),
    /** 관리자가 등록한 카탈로그 항목 — 이름은 도구 이름 앞에 붙는다 */
    template: z.object({
        id: z.string().min(1).max(120),
        name: z.string().min(1).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'name 은 영숫자/언더스코어/하이픈만 허용'),
        args: z.record(z.string().max(120), z.union([z.string().max(512), z.number(), z.boolean()])).optional(),
    }).strict().optional(),
    /** 올린 스킬 파일 — 크기는 원본 해석이 본다(SKILL_FILE_TOO_LARGE) */
    file: z.object({ name: z.string().min(1).max(200), content: z.string().min(1) }).strict().optional(),
    choice: z.string().max(300).optional(),
    path: z.string().max(500).optional(),
    ref: z.string().max(200).optional(),
    accessToken: z.string().max(200).optional(),
}).strict().refine(
    (b) => [b.address, b.catalogId, b.extensionId, b.template, b.file].filter((x) => x !== undefined).length === 1,
    'address·catalogId·extensionId·template·file 중 하나만 보내세요',
);

const applySchema = z.object({
    select: z.array(z.string().max(600)).max(200).optional(),
    env: z.record(z.string().max(600), z.record(z.string().max(200), z.string().max(INSTALL_INPUT_MAX_CHARS))).optional(),
}).strict();

/** 붙여 넣은 설정과 접속 값은 글자 그대로 받는다 — 형식은 스키마와 주소 해석기가 본다 */
const exact = { sanitizeInput: false } as const;

export const installRouter = Router();
installRouter.use(createAdvancedRateLimiter({
    name: 'install',
    windowMs: RL_INSTALL.windowMs,
    ipLimit: RL_INSTALL.ipLimit,
    userLimit: RL_INSTALL.userLimit,
    endpointRules: [{ path: /^POST:.*\/install\/plans\/?$/, limit: RL_INSTALL.planLimit }],
    message: '설치 요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
    skip: (req) => req.method === 'GET',
}));
installRouter.use(requireAuth);

function actorOf(req: Request, res: Response): { userId: string; isAdmin: boolean } | null {
    const userId = requestUserId(req);
    if (!userId) { res.status(401).json(unauthorized()); return null; }
    return { userId, isAdmin: isAdminRole(req.user?.role) };
}

/** 연결하지 못한 서버가 남긴 글은 관리자에게만 — 그 밖에는 사유 코드만 나간다 */
function planView(stored: StoredInstallPlan, all: McpServerConnection[], isAdmin: boolean) {
    const connections = isAdmin ? all : all.map(({ error: _error, ...c }) => c);
    return stored.plan ? planSummary(stored.id, stored.plan, stored.expiresAt) : stored.result ? appliedSummary(stored, stored.result, connections) : null;
}

installRouter.post('/plans', validateWithSecurity(createSchema, exact), asyncHandler(async (req: Request, res: Response) => {
    const actor = actorOf(req, res);
    if (!actor) return;
    const { plugin, ...target } = req.body as z.infer<typeof createSchema>;
    const created = await new InstallService().createPlan({ ...target, ...(plugin && !target.choice ? { choice: plugin } : {}) }, actor);
    res.json(success(createdPlanView(created)));
}));

installRouter.get('/plans/:id', asyncHandler(async (req: Request, res: Response) => {
    const actor = actorOf(req, res);
    if (!actor) return;
    const service = new InstallService();
    const stored = await service.getPlan(String(req.params.id), actor.userId);
    res.json(success({ plan: planView(stored, await service.connections(stored), actor.isAdmin) }));
}));

installRouter.get('/plans/:id/component', asyncHandler(async (req: Request, res: Response) => {
    const actor = actorOf(req, res);
    if (!actor) return;
    const component = await new InstallService().getComponent(String(req.params.id), actor.userId, String(req.query.componentId ?? ''));
    res.json(success({ component: componentContent(component) }));
}));

installRouter.post('/plans/:id/apply', validateWithSecurity(applySchema, exact), asyncHandler(async (req: Request, res: Response) => {
    const actor = actorOf(req, res);
    if (!actor) return;
    const body = req.body as z.infer<typeof applySchema>;
    const planId = String(req.params.id);
    const service = new InstallService();
    try {
        await service.applyPlan({ userId: actor.userId, planId, ...body });
    } catch (e) {
        if (!(e instanceof InstallInputMissingError)) throw e;
        res.status(e.statusCode).json(apiError(e.installCode, e.message, { missing: e.missing }));
        return;
    }
    const stored = await service.getPlan(planId, actor.userId);
    res.json(success({ plan: planView(stored, await service.connections(stored), actor.isAdmin) }));
}));

installRouter.post('/plans/:id/reconnect', asyncHandler(async (req: Request, res: Response) => {
    const actor = actorOf(req, res);
    if (!actor) return;
    const service = new InstallService();
    const stored = await service.getPlan(String(req.params.id), actor.userId);
    res.json(success({ plan: planView(stored, await service.reconnect(stored), actor.isAdmin) }));
}));

installRouter.delete('/plans/:id', asyncHandler(async (req: Request, res: Response) => {
    const actor = actorOf(req, res);
    if (!actor) return;
    res.json(success({ discarded: await new InstallService().discardPlan(String(req.params.id), actor.userId) }));
}));
