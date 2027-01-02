/**
 * MCP 카탈로그 조회 + start/stop + instances REST API. 설치는 Base 의 설치 흐름(docs/architecture/install.md)이 한다.
 *
 * `/api/mcp` prefix 에 마운트되며 mcp.routes 와 분리되어 있다 — 책임 분리:
 *   - mcp.routes.ts        : 서버 조회·수정·삭제
 *   - mcp-catalog.routes.ts: 카탈로그 조회 + lifecycle 조회
 *
 */
import { Router, Request, Response } from 'express';
import { requireAuth } from '../../../auth';
import { AppError, asyncHandler } from '../../../utils/error-handler';
import { success, forbidden, notFound } from '../../../utils/api-response';
import { McpCatalogRepository } from '../data/mcp-catalog-repository';
import { canStartStopServer } from './mcp-visibility';
import { getUnifiedDatabase } from '../../../data/models/unified-database';
import { getLifecycleSupervisor } from '../lifecycle-supervisor';
import { getUnifiedMCPClient } from '../index';
import { releaseClock } from '../release-clock';
import { connectFailureFor, instanceNoteFor, startFailureTextFor } from '../connect-error-view';
import { connectGlobalServer } from './mcp-global-connect';
import { McpServerDisabledError } from '../server-disabled.error';
import { createLogger } from '../../../utils/logger';
import { transportNoticeFields } from '../transport-notices';
import { catalogExtensionLookup } from '../extension-awareness';
import { McpNegotiationRepository } from '../data/mcp-negotiation-repository';

const logger = createLogger('McpCatalogRoutes');

export const mcpCatalogRouter = Router();

// GET /api/mcp/catalog — 전체 카탈로그 (제한 없음)
mcpCatalogRouter.get('/catalog', requireAuth, asyncHandler(async (_req: Request, res: Response) => {
    const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());
    // MCP-3 — 옮겨 가거나 꺼지는 엔드포인트의 템플릿에 안내를 붙인다(해당 없으면 종전 그대로)
    const rows = await repo.listCatalog();
    // MCP-5 — 그 템플릿으로 설치된 서버가 선언한 확장(미선언이면 없음)
    const extFields = await catalogExtensionLookup(new McpNegotiationRepository(getUnifiedDatabase().getPool()), rows.map(t => t.id));
    const templates = rows.map(t => ({ ...t, ...transportNoticeFields(t.transport_type, t.url_template), ...extFields(t.id) }));
    res.json(success({ templates, total: templates.length }));
}));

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
    res.json(success({ instances: instances.filter(i => i.mcp_server_id === server.id)
        .map(i => ({ ...i, last_error: instanceNoteFor(actor, server, i.status, i.last_error) })) }));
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
    res.json(success({ metrics: { ...metrics, lastErrorMessage: instanceNoteFor(actor, server, 'crashed', metrics.lastErrorMessage) } }));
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
    const since = releaseClock.now(); // 첫 조회 전 — 읽는 동안 해제된 서버를 띄우지 않는다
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
            const status = await connectGlobalServer(server.id, since);
            logger.info(`start 성공(global) s=${server.id} actor=${actor.id}`);
            res.status(202).json(success({ status: status?.status ?? 'running' }));
        } catch (e) {
            if (e instanceof AppError) throw connectFailureFor(actor, server, e);
            const msg = e instanceof Error ? e.message : String(e);
            logger.error(`start 실패(global) s=${server.id}: ${msg}`);
            res.status(500).json({ ok: false, error: startFailureTextFor(actor, server, msg) });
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
        await supervisor.spawnUserServer(ownerId, server.id, since);
        logger.info(`start 성공 s=${server.id} owner=${ownerId} actor=${actor.id}`);
        res.status(202).json(success({ status: 'running' }));
    } catch (e) {
        if (e instanceof AppError) throw connectFailureFor(actor, server, e);
        const msg = e instanceof Error ? e.message : String(e);
        logger.error(`start 실패 s=${server.id}: ${msg}`);
        await repo.recordInstanceTransition(server.id, actor.id, 'crashed', undefined, msg).catch(() => { /* noop */ });
        res.status(500).json({ ok: false, error: startFailureTextFor(actor, server, msg) });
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
