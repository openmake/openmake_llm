/**
 * 승인 대기 MCP 서버 — 사용자 확인 없이 들어온 설치(조직 배포)를 본인이 켜거나 거절한다.
 *
 *   GET  /api/mcp/servers/drafts       — 본인 초안 목록
 *   POST /api/mcp/servers/:id/approve  — draft → active (+ env override)
 *   POST /api/mcp/servers/:id/reject   — draft → archived
 *
 * 승인·거절은 본인 또는 관리자만. 위험 명령이 든 초안은 승인하지 않고(409), 필수 접속 값은 모두 채워져야 한다(422).
 *
 * @module addons/mcp-runtime/routes/mcp-server-drafts.routes
 */
import {
    extensionRemoteMcpEnabled,
    checkExtensionRemoteMcp, verifyRemoteRegistrationUrl,
} from '../../../runtime-ports/extension-remote-mcp';
import { EXTENSION_MCP_SERVER_BLOCKED_CODE, isBlockedByConvention, type ConventionFinding } from '../../../runtime-ports/extension-mcp-server-policy';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { approveMcpServerDraftSchema } from '../schemas/mcp-server-drafts.schema';
import { getPool } from '../../../runtime-ports/db-access';
import { isAdminRole, requireAuth } from '../../../runtime-ports/request-auth';
import { McpServerDraftRepository, missingRequiredEnv } from '../data/mcp-server-draft-repository';
import { classifyConnectError } from '../connect-error';
import { getLifecycleSupervisor } from '../lifecycle-supervisor';
import { assertNetworkPermitted, McpServerPermissionError } from '../server-network';
import { createLogger } from '../../../utils/logger';
import { auditMcpServerCreated, auditMcpIngestDenied } from './mcp-server-audit';
import { assertNoControlEnv, McpCatalogInputError } from '../data/mcp-catalog-input';

const logger = createLogger('McpServerDraftRoutes');

function extractUserId(req: Request): string | undefined {
    const direct = (req as Request & { userId?: string }).userId;
    if (direct) return direct;
    if (req.user) {
        if ('userId' in req.user) return (req.user as { userId: string }).userId;
        return req.user.id?.toString();
    }
    return undefined;
}

function requireDraftAuth(req: Request, res: Response, next: NextFunction): void {
    if (extractUserId(req)) {
        next();
        return;
    }
    requireAuth(req, res, next).catch(next);
}

/** `pool` 은 테스트 주입용 — 기본은 공용 풀 */
export function createMcpServerDraftRouter(pool: () => Pool = getPool): Router {
    const router = Router();

    router.use(requireDraftAuth);

    router.get('/drafts', async (req: Request, res: Response) => {
        try {
            const userId = extractUserId(req);
            if (!userId) {
                res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
                return;
            }
            const repository = new McpServerDraftRepository(pool());
            const drafts = await repository.listDrafts(userId, 50);
            res.json({ success: true, data: drafts });
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            res.status(500).json({ success: false, error: 'LIST_FAILED', message: msg });
        }
    });

    router.post('/:id/approve', async (req: Request, res: Response) => {
        try {
            const userId = extractUserId(req);
            const role = req.user?.role;
            if (!userId) {
                res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
                return;
            }

            const parsed = approveMcpServerDraftSchema.safeParse(req.body || {});
            if (!parsed.success) {
                res.status(400).json({ success: false, error: 'VALIDATION_FAILED', details: parsed.error.issues });
                return;
            }

            const repository = new McpServerDraftRepository(pool());
            const draft = await repository.getById(req.params.id);
            if (!draft) {
                res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
                return;
            }
            if (draft.user_id !== userId && !isAdminRole(role)) {
                auditMcpIngestDenied(req, draft.id, 'ingest_approve');
                res.status(403).json({ success: false, error: 'FORBIDDEN' });
                return;
            }
            if (draft.status !== 'draft') {
                res.status(409).json({ success: false, error: 'NOT_DRAFT', status: draft.status });
                return;
            }

            const findings = (draft.manifest_meta as { conventionFindings?: ConventionFinding[] } | null)?.conventionFindings;
            const blocked = isBlockedByConvention(findings);
            if (blocked) {
                res.status(409).json({
                    success: false,
                    error: 'CONVENTION_BLOCKED',
                    message: '위험 명령 패턴이 감지되어 승인할 수 없습니다. 원본을 고친 뒤 다시 설치하세요.',
                });
                return;
            }

            const mergedEnv: Record<string, string> = { ...(draft.env || {}), ...(parsed.data.envOverrides || {}) };
            // 저장될 env 의 제어 키(NODE_OPTIONS·GIT_DIR 등)는 활성화 전에 거부 — 키 이름만 돌려준다(값 미노출)
            try { assertNoControlEnv(mergedEnv); } catch (e) {
                if (!(e instanceof McpCatalogInputError)) throw e;
                res.status(400).json({ success: false, error: 'INVALID_ENV_KEYS', message: e.message });
                return;
            }
            const missing = missingRequiredEnv(draft.manifest_meta, mergedEnv);
            if (missing.length > 0) {
                res.status(422).json({
                    success: false,
                    error: 'REQUIRED_ENV_MISSING',
                    missing,
                });
                return;
            }

            await assertNetworkPermitted(pool(), draft);

            // 원격 관리 등록(opt-in EXTENSION_REMOTE_MCP_ENABLED) — 선언 URL 고정·SSRF·MCP 서버 정책(§8-3)을 승인 시점에 다시 본다.
            // 꺼져 있으면 종전 그대로(검사 없이 승인)
            const meta = (draft.manifest_meta ?? {}) as { source?: string };
            const remoteManaged = extensionRemoteMcpEnabled() && draft.transport_type !== 'stdio' && meta.source === 'extension';
            if (remoteManaged) {
                const integrity = verifyRemoteRegistrationUrl(draft.url, draft.manifest_meta);
                if (!integrity.allowed) {
                    res.status(409).json({ success: false, error: integrity.code, message: integrity.reason });
                    return;
                }
                const gate = await checkExtensionRemoteMcp({
                    phase: 'approve', userId: String(draft.user_id ?? userId), serverKey: draft.name,
                    transportType: draft.transport_type, url: draft.url, command: draft.command, args: draft.args,
                });
                if (!gate.allowed) {
                    res.status(gate.code === EXTENSION_MCP_SERVER_BLOCKED_CODE ? 403 : 400).json({ success: false, error: gate.code, message: gate.reason });
                    return;
                }
            }

            const approved = await repository.approve({
                id: req.params.id,
                userId,
                isAdmin: isAdminRole(role),
                envOverrides: parsed.data.envOverrides,
                enableImmediately: parsed.data.enableImmediately !== false,
            });
            if (!approved) {
                res.status(404).json({ success: false, error: 'APPROVE_FAILED' });
                return;
            }
            logger.info(`mcp-server approved: ${req.params.id} (user=${userId})`);
            auditMcpServerCreated(req, { id: approved.id, name: approved.name, source: 'git_ingest' });

            // 승인 즉시 spawn — from-catalog 설치와 대칭. 그전엔 DB 만 갱신하고 끝나서 첫 연결이
            // 다음 로그인/채팅 시작으로 미뤄졌다(그마저 auto_spawn=FALSE 로 막혀 영영 안 붙었음,
            // 2026-08-26). best-effort: 실패해도 승인은 유지되고 원인은 instance 이력(connectionError)
            // 으로 보이며 다음 ensureUserServers 가 멱등 재시도한다. 풀 소유자는 승인자가 아니라
            // 서버 소유자(user_id) — admin 이 남의 draft 를 승인해도 그 사용자의 풀에 띄운다.
            // 원격 서버가 로그인을 요구하면 `oauthRequired` — 클라이언트가 OAuth 시작(/api/mcp/servers/:id/oauth/start)으로 잇고 콜백이 연결한다.
            let spawned = false;
            let oauthRequired = false;
            if (approved.enabled && approved.auto_spawn && approved.user_id) {
                const supervisor = getLifecycleSupervisor();
                if (supervisor) {
                    try {
                        await supervisor.spawnUserServer(approved.user_id, approved.id);
                        spawned = true;
                        logger.info(`approve 즉시 spawn 성공: ${approved.id}`);
                    } catch (e) {
                        const failure = classifyConnectError(e, { remote: draft.transport_type !== 'stdio' });
                        oauthRequired = failure.code === 'auth_required';
                        logger.warn(`approve 즉시 spawn 실패(승인 유지): ${approved.id} [${failure.code}] ${failure.message}`);
                    }
                }
            }
            res.json({ success: true, data: approved, spawned, ...(oauthRequired ? { oauthRequired } : {}) });
        } catch (e) {
            if (e instanceof McpServerPermissionError) {
                res.status(e.statusCode).json({ success: false, error: e.code, message: e.message });
                return;
            }
            const msg = e instanceof Error ? e.message : String(e);
            res.status(500).json({ success: false, error: 'APPROVE_ERROR', message: msg });
        }
    });

    router.post('/:id/reject', async (req: Request, res: Response) => {
        try {
            const userId = extractUserId(req);
            const role = req.user?.role;
            if (!userId) {
                res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
                return;
            }

            const repository = new McpServerDraftRepository(pool());
            const draft = await repository.getById(req.params.id);
            if (!draft) {
                res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
                return;
            }
            if (draft.user_id !== userId && !isAdminRole(role)) {
                auditMcpIngestDenied(req, draft.id, 'ingest_reject');
                res.status(403).json({ success: false, error: 'FORBIDDEN' });
                return;
            }

            const rejected = await repository.reject(req.params.id, userId, isAdminRole(role));
            if (!rejected) {
                res.status(409).json({ success: false, error: 'NOT_DRAFT', status: draft.status });
                return;
            }
            logger.info(`mcp-server rejected: ${req.params.id} (user=${userId})`);
            res.json({ success: true, data: rejected });
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            res.status(500).json({ success: false, error: 'REJECT_ERROR', message: msg });
        }
    });

    return router;
}

export const mcpServerDraftRouter = createMcpServerDraftRouter();
