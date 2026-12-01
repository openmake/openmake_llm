/**
 * MCP 카탈로그 + from-catalog + start/stop + instances REST API.
 *
 * `/api/mcp` prefix 에 마운트되며 mcp.routes 와 분리되어 있다 — 책임 분리:
 *   - mcp.routes.ts        : 기존 servers CRUD (admin global + user 등록 visibility 분기)
 *   - mcp-catalog.routes.ts: 카탈로그 select → from-catalog 등록 + lifecycle 조회
 *
 */
import { resolveEffectivePolicy } from '../../../services/org/effective-policy';
import { Router, Request, Response } from 'express';
import { requireAuth } from '../../../auth';
import { validateWithSecurity } from '../../../middlewares/validation';
import { AppError, asyncHandler } from '../../../utils/error-handler';
import { success, badRequest, forbidden, notFound } from '../../../utils/api-response';
import { McpCatalogRepository } from '../data/mcp-catalog-repository';
import { canRegisterServer, canStartStopServer } from './mcp-visibility';
import { McpFromCatalogPayloadSchema } from '../schemas/mcp-catalog.schema';
import type { McpFromCatalogPayload } from '../schemas/mcp-catalog.schema';
import { getUnifiedDatabase } from '../../../data/models/unified-database';
import { getLifecycleSupervisor } from '../lifecycle-supervisor';
import { getUnifiedMCPClient } from '../index';
import { connectGlobalServer } from './mcp-global-connect';
import { McpServerDisabledError } from '../server-disabled.error';
import { createLogger } from '../../../utils/logger';
import { McpCatalogInputError } from '../../../security/spawn-env-policy';
import { auditMcpServerCreated, auditMcpRegisterDenied } from './mcp-server-audit';
import { transportNoticeFields } from '../transport-notices';
import { catalogExtensionLookup } from '../extension-awareness';
import { McpNegotiationRepository } from '../data/mcp-negotiation-repository';
import { assertMcpServerRegistrationAllowed } from '../../../runtime-ports/extension-mcp-server-policy';
import { renderArgs, renderUrl } from '../data/mcp-catalog-helpers';
import { validateCatalogInput } from '../data/mcp-catalog-input';

const logger = createLogger('McpCatalogRoutes');

export const mcpCatalogRouter = Router();

// GET /api/mcp/catalog — 전체 카탈로그 (제한 없음)
mcpCatalogRouter.get('/catalog', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());
    // MCP-3 — 옮겨 가거나 꺼지는 엔드포인트의 템플릿에 안내를 붙인다(플래그 OFF 면 종전 그대로)
    const rows = await repo.listCatalog();
    // MCP-5 — 그 템플릿으로 설치된 서버가 선언한 확장(플래그 OFF·미선언이면 없음)
    const extFields = await catalogExtensionLookup(new McpNegotiationRepository(getUnifiedDatabase().getPool()), rows.map(t => t.id));
    const templates = rows.map(t => ({ ...t, ...transportNoticeFields(t.transport_type, t.url_template), ...extFields(t.id) }));
    res.json(success({ templates, total: templates.length }));
}));

// POST /api/mcp/servers/from-catalog — 카탈로그 템플릿으로 사용자 서버 등록
mcpCatalogRouter.post(
    '/servers/from-catalog',
    requireAuth,
    validateWithSecurity(McpFromCatalogPayloadSchema, { preserveFormattingFields: ['args', 'env'] }), // 비밀값·인자 원문 유지
    asyncHandler(async (req: Request, res: Response) => {
        const userId = String(req.user?.id ?? '');
        const role = req.user?.role ?? 'user';
        const actor = { id: userId, role };
        const payload = req.body as McpFromCatalogPayload;
        const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());

        const template = await repo.getCatalogTemplate(payload.template_id);
        if (!template) {
            res.status(404).json(notFound('catalog template'));
            return;
        }
        // 조직 허용 서버 목록(129) — 활성 조직이 MCP_ALLOWED_SERVERS 를 두면 목록 밖 템플릿 설치를 막는다.
        const { mcpAllowedServers } = await resolveEffectivePolicy(userId);
        if (mcpAllowedServers && !mcpAllowedServers.includes(payload.template_id)) {
            auditMcpRegisterDenied(req, 'org_policy', { templateId: payload.template_id });
            res.status(403).json(forbidden('조직 정책으로 허용되지 않은 MCP 서버입니다.'));
            return;
        }

        const check = canRegisterServer(actor, {
            visibility: payload.visibility,
            catalog_template_id: payload.template_id,
        });
        if (!check.allowed) {
            auditMcpRegisterDenied(req, check.reason, { templateId: payload.template_id, visibility: payload.visibility });
            res.status(403).json(forbidden(check.reason));
            return;
        }

        let created;
        try {
            // 확장 MCP 서버 정책(§8-3, opt-in, Base) — 저장·즉시 spawn 전, 저장될 값과 같은 렌더 결과로 판정(거절 403).
            // 렌더는 강제 ON 일 때만(지연 함수) — OFF 면 입력 오류 문구·순서가 종전 그대로다(createFromCatalog 가 검증).
            await assertMcpServerRegistrationAllowed({
                userId: actor.id,
                origin: 'catalog',
                server: () => (validateCatalogInput(template, payload), {
                    name: payload.name,
                    transport: template.transport_type,
                    command: template.transport_type === 'stdio' ? ((template.command_template ?? '').split(/\s+/).filter(Boolean)[0] ?? null) : null,
                    args: renderArgs(template, payload.args) as string[],
                    url: renderUrl(template, payload.args),
                }),
            });
            created = await repo.createFromCatalog(payload, template, actor.id);
        } catch (e) {
            if (e instanceof McpCatalogInputError) { res.status(400).json(badRequest(e.message)); return; }
            throw e;
        }
        logger.info(`from-catalog 등록: ${created.id} (template=${template.id}, user=${actor.id})`);
        auditMcpServerCreated(req, { id: created.id, name: created.name, source: 'catalog' });

        // 설치 즉시 spawn — auto_spawn 서버를 바로 풀에 연결해 재로그인/다음 채팅을 기다리지 않고
        // LLM 도구로 사용 가능하게 한다(완전 통합). best-effort: spawn 실패해도 등록은 유지되며
        // 다음 onChatStart 가 멱등 재시도한다. createFromCatalog 는 enabled=TRUE 고정이라 auto_spawn 만 확인.
        if (created.auto_spawn) {
            const supervisor = getLifecycleSupervisor();
            if (supervisor) {
                try {
                    await supervisor.spawnUserServer(actor.id, created.id);
                    logger.info(`from-catalog 즉시 spawn 성공: ${created.id}`);
                } catch (e) {
                    logger.warn(`from-catalog 즉시 spawn 실패(등록 유지): ${created.id}: ${e instanceof Error ? e.message : String(e)}`);
                }
            }
        }
        res.status(201).json(success({ server: { ...created, ...transportNoticeFields(created.transport_type, created.url) } }));
    }),
);

// GET /api/mcp/servers/:id/instances — 본인 서버의 lifecycle 인스턴스
mcpCatalogRouter.get('/servers/:id/instances', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const userId = String(req.user?.id ?? '');
    const role = req.user?.role ?? 'user';
    const actor = { id: userId, role };
    const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());
    const server = await repo.getServerById(req.params.id);
    if (!server) {
        res.status(404).json(notFound('서버'));
        return;
    }
    if (!canStartStopServer(actor, server)) {
        res.status(403).json(forbidden('조회 권한 없음'));
        return;
    }
    const ownerId = server.user_id ?? actor.id;
    const instances = await repo.listInstances(ownerId);
    res.json(success({ instances: instances.filter(i => i.mcp_server_id === server.id) }));
}));

// GET /api/mcp/servers/:id/metrics — Phase 5: aggregate instance metrics
mcpCatalogRouter.get('/servers/:id/metrics', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const userId = String(req.user?.id ?? '');
    const role = req.user?.role ?? 'user';
    const actor = { id: userId, role };
    const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());
    const server = await repo.getServerById(req.params.id);
    if (!server) {
        res.status(404).json(notFound('서버'));
        return;
    }
    if (!canStartStopServer(actor, server)) {
        res.status(403).json(forbidden('조회 권한 없음'));
        return;
    }
    const ownerId = server.user_id ?? actor.id;
    const metrics = await repo.getServerInstanceMetrics(req.params.id, ownerId);
    res.json(success({ metrics }));
}));

// POST /api/mcp/servers/:id/instances/health-check — Phase 5.2: pid 기반 alive 검증
mcpCatalogRouter.post('/servers/:id/instances/health-check', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const userId = String(req.user?.id ?? '');
    const role = req.user?.role ?? 'user';
    const actor = { id: userId, role };
    const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());
    const server = await repo.getServerById(req.params.id);
    if (!server) {
        res.status(404).json(notFound('서버'));
        return;
    }
    if (!canStartStopServer(actor, server)) {
        res.status(403).json(forbidden('조회 권한 없음'));
        return;
    }
    const ownerId = server.user_id ?? actor.id;
    const result = await repo.verifyRunningInstancesByPid(req.params.id, ownerId);
    logger.info(`health-check ${req.params.id}: verified=${result.verified} declaredDead=${result.declaredDead} missingPid=${result.missingPid}`);
    res.json(success({ result }));
}));

// GET /api/mcp/instances/summary — Phase 5: 사용자 전체 통합 summary
mcpCatalogRouter.get('/instances/summary', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const userId = String(req.user?.id ?? '');
    const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());
    const summary = await repo.getUserInstancesSummary(userId);
    res.json(success({ summary }));
}));

// POST /api/mcp/servers/:id/start — lifecycle-supervisor 를 통해 실제 spawn
mcpCatalogRouter.post('/servers/:id/start', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const userId = String(req.user?.id ?? '');
    const role = req.user?.role ?? 'user';
    const actor = { id: userId, role };
    const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());
    const server = await repo.getServerById(req.params.id);
    if (!server) {
        res.status(404).json(notFound('서버'));
        return;
    }
    if (!canStartStopServer(actor, server)) {
        res.status(403).json(forbidden('start 권한 없음'));
        return;
    }
    if (!server.enabled) throw new McpServerDisabledError();
    // 전역 서버는 유저풀이 아니라 전역 registry 로 — /connect 와 같은 경로(mcp-global-connect.ts).
    // 그전엔 `spawnUserServer(actor.id, …)` 로 보내 supervisor 가 `서버 소유자 불일치` 로 throw
    // → 500 + 전역 서버에 actor 명의 crashed 이력이 남았다(2026-08-25 noapi-google-search 실측).
    if (server.visibility === 'global') {
        try {
            const status = await connectGlobalServer(server.id);
            logger.info(`start 성공(global) s=${server.id} actor=${actor.id}`);
            res.status(202).json(success({ status: status?.status ?? 'running' }));
        } catch (e) {
            if (e instanceof AppError) throw e;
            const msg = e instanceof Error ? e.message : String(e);
            logger.error(`start 실패(global) s=${server.id}: ${msg}`);
            res.status(500).json({ ok: false, error: msg });
        }
        return;
    }

    const ownerId = String(server.user_id);
    const supervisor = getLifecycleSupervisor();
    if (!supervisor) {
        res.status(503).json({ ok: false, error: 'lifecycle-supervisor 미초기화' });
        return;
    }
    try {
        await supervisor.spawnUserServer(ownerId, server.id);
        logger.info(`start 성공 s=${server.id} owner=${ownerId} actor=${actor.id}`);
        res.status(202).json(success({ status: 'running' }));
    } catch (e) {
        if (e instanceof AppError) throw e;
        const msg = e instanceof Error ? e.message : String(e);
        logger.error(`start 실패 s=${server.id}: ${msg}`);
        await repo.recordInstanceTransition(server.id, actor.id, 'crashed', undefined, msg).catch(() => { /* noop */ });
        res.status(500).json({ ok: false, error: msg });
    }
}));

// POST /api/mcp/servers/:id/stop — lifecycle-supervisor 의 kill + DB 'stopped'
mcpCatalogRouter.post('/servers/:id/stop', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const userId = String(req.user?.id ?? '');
    const role = req.user?.role ?? 'user';
    const actor = { id: userId, role };
    const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());
    const server = await repo.getServerById(req.params.id);
    if (!server) {
        res.status(404).json(notFound('서버'));
        return;
    }
    if (!canStartStopServer(actor, server)) {
        res.status(403).json(forbidden('stop 권한 없음'));
        return;
    }
    // start 와 대칭 — 전역 서버는 registry 에 떠 있으므로 유저풀 kill 은 no-op 이고
    // actor 명의 'stopped' 이력만 남기던 것을 registry 해제로 바꾼다.
    if (server.visibility === 'global') {
        await getUnifiedMCPClient().getServerRegistry().disconnectServer(server.id).catch(() => { /* 미등록이면 무시 */ });
        res.status(202).json(success({ status: 'stopped' }));
        return;
    }
    const ownerId = String(server.user_id);
    const supervisor = getLifecycleSupervisor();
    if (supervisor) {
        await supervisor.killUserServer(ownerId, server.id).catch(e => {
            logger.warn(`kill 실패 s=${server.id}: ${e instanceof Error ? e.message : String(e)}`);
        });
    }
    // killUserServer 가 pool 비어있을 때 일찍 return 하므로 transition 보장 위해 명시 호출
    await repo.recordInstanceTransition(server.id, actor.id, 'stopped').catch(() => { /* noop */ });
    res.status(202).json(success({ status: 'stopped' }));
}));
