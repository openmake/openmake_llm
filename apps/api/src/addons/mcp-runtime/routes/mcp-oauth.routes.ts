/**
 * 원격 MCP 서버 OAuth 라우트 — mount: `/api/mcp`
 *
 *   POST   /servers/:id/oauth/start   → { authorizationUrl }  (프론트가 브라우저를 이동)
 *   GET    /oauth/callback?code&state&iss → 토큰 교환 → 서버 재연결 → 커넥터 탭으로 리디렉트
 *   DELETE /servers/:id/oauth         → 토큰·등록 삭제(로그아웃) + 연결 정리
 *   GET    /oauth/client-metadata.json → CIMD 문서(MCP-4, 인증 없음 — 인가 서버가 가져간다. 공개 HTTPS origin 이 없으면 404)
 *
 * SDK `auth()` 를 그대로 쓴다 — 리소스 메타데이터 발견(RFC 9728) → AS 메타데이터(RFC 8414) →
 * 동적 등록(RFC 7591) → PKCE 인가 URL 생성까지 SDK 가 하고, 이 라우트는 provider 가 붙잡은
 * URL 을 돌려주거나(start) code 를 넘겨 토큰을 받는다(callback).
 *
 * 🔒 콜백은 `requireAuth` 다 — 인가 서버가 브라우저를 돌려보내므로 우리 쿠키가 따라온다.
 *    state 는 KV 1회용이고 그 안의 userId 가 요청 사용자와 같아야 한다(타인 세션에 토큰 심기 차단).
 *    외부로 나가는 fetch 는 전부 `createPinnedFetch`(SSRF 가드) 를 쓴다.
 *
 * @module routes/mcp-oauth.routes
 */
import { Router, type Request, type Response } from 'express';
import { auth, IssuerMismatchError } from '@modelcontextprotocol/client';
import { requireAuth } from '../../../auth';
import { asyncHandler } from '../../../utils/error-handler';
import { success, badRequest, notFound, forbidden } from '../../../utils/api-response';
import { getUnifiedDatabase } from '../../../data/models/unified-database';
import { McpCatalogRepository } from '../data/mcp-catalog-repository';
import { McpOAuthRepository } from '../data/mcp-oauth-repository';
import { McpOAuthProvider, consumeMcpOAuthState } from '../oauth-provider';
import { getLifecycleSupervisor } from '../lifecycle-supervisor';
import { releaseClock } from '../release-clock';
import { createPinnedFetch } from '../../../security/ssrf-guard';
import { EXTENSION_REMOTE_MCP_CODES } from '../../../runtime-ports/extension-remote-mcp';
import { canStartStopServer } from './mcp-visibility';
import { buildCimdDocument, MCP_OAUTH_CIMD_CACHE_MAX_AGE_SEC, MCP_OAUTH_CIMD_ROUTE } from '../oauth-cimd';
import { classifyConnectError } from '../connect-error';
import { McpSignInError, signInError } from '../sign-in-error';
import { createLogger } from '../../../utils/logger';

const logger = createLogger('McpOAuthRoutes');
export const mcpOAuthRouter = Router();

/** 리디렉트 목적지 — 결과와 서버명을 쿼리로 싣는다 (상대경로라 open-redirect 없음) */
function returnTo(result: 'ok' | 'error', extra: Record<string, string> = {}): string {
    const q = new URLSearchParams({ mcpOauth: result, ...extra });
    q.set("type", "mcp");
    return `/extensions?${q.toString()}`;
}

/**
 * CIMD 문서 — 인가 서버가 client_id URL 로 직접 가져가므로 인증이 없다. 공개 정보(이름·콜백 주소)만 싣고
 * 시크릿은 없다. 공개 HTTPS origin 이 없으면 404(존재를 드러내지 않는다).
 */
mcpOAuthRouter.get(MCP_OAUTH_CIMD_ROUTE, (_req: Request, res: Response) => {
    const doc = buildCimdDocument();
    if (!doc) { res.status(404).json(notFound('리소스')); return; }
    res.set('Cache-Control', `public, max-age=${MCP_OAUTH_CIMD_CACHE_MAX_AGE_SEC}`);
    res.type('application/json').send(JSON.stringify(doc));
});

/** 원격 transport 인 사용자 소유 서버만 OAuth 대상이다 */
async function loadOAuthTarget(req: Request, res: Response, opts: { forLogin?: boolean } = {}) {
    const userId = String(req.user?.id ?? '');
    const actor = { id: userId, role: req.user?.role ?? 'user' };
    const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());
    const server = await repo.getServerById(req.params.id);
    if (!server) { res.status(404).json(notFound('서버')); return null; }
    if (!canStartStopServer(actor, server)) { res.status(403).json(forbidden('해당 서버를 변경할 권한이 없습니다')); return null; }
    if (server.transport_type === 'stdio' || !server.url) {
        res.status(400).json(badRequest('원격(sse/streamable-http) 서버만 OAuth 로그인을 지원합니다'));
        return null;
    }
    // 원격 관리 등록 — 승인 전 서버는 OAuth 로그인(=토큰 발급·연결)도 시작하지 않는다
    if (opts.forLogin && (await repo.getServerStatus(server.id)) !== 'active') {
        res.status(409).json({ success: false, error: EXTENSION_REMOTE_MCP_CODES.NOT_APPROVED, message: '승인한 뒤 로그인할 수 있습니다' });
        return null;
    }
    return { server, userId, ownerId: String(server.user_id ?? userId) };
}

/** 인가 URL 발급 — provider 가 redirectToAuthorization 으로 붙잡은 URL 을 돌려준다 */
mcpOAuthRouter.post('/servers/:id/oauth/start', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const target = await loadOAuthTarget(req, res, { forLogin: true });
    if (!target) return;
    const provider = new McpOAuthProvider({ serverId: target.server.id, userId: target.ownerId });
    // 기존 토큰이 있으면 SDK 가 갱신을 시도해 AUTHORIZED 를 돌려줄 수 있다 — 그 경우 로그인 불필요.
    // 재로그인을 강제하려면 먼저 DELETE 로 지운다.
    // 사전 등록 클라이언트(155)의 scope — 없으면 SDK 가 보호 리소스 메타의 scopes_supported 전체를 요청한다.
    const scope = await provider.requestedScope();
    const result = await auth(provider, { serverUrl: target.server.url as string, fetchFn: createPinnedFetch(), ...(scope ? { scope } : {}) })
        .catch((e: unknown) => {
            const failure = signInError(e);
            logger.warn(`OAuth 시작 실패 s=${target.server.id} u=${target.ownerId} [${failure.code}] ${classifyConnectError(e).message}`);
            throw failure;
        });
    if (result === 'AUTHORIZED') {
        res.json(success({ authorized: true, authorizationUrl: null }));
        return;
    }
    if (!provider.capturedAuthorizationUrl) throw new McpSignInError('MCP_SIGN_IN_FAILED');
    logger.info(`OAuth start s=${target.server.id} u=${target.ownerId} → ${provider.capturedAuthorizationUrl.origin}`);
    res.json(success({ authorized: false, authorizationUrl: provider.capturedAuthorizationUrl.toString() }));
}));

/** 인가 콜백 — code 를 토큰으로 바꾸고 서버를 다시 띄운 뒤 커넥터 탭으로 돌려보낸다 */
mcpOAuthRouter.get('/oauth/callback', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const iss = typeof req.query.iss === 'string' ? req.query.iss : undefined; // 발급자(RFC 9207) — SDK 가 대조한다
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const providerError = typeof req.query.error === 'string' ? req.query.error : '';
    if (providerError) {
        const denied = state ? await consumeMcpOAuthState(state) : null;
        const item = denied && denied.userId === String(req.user?.id ?? '') ? denied.serverId : null;
        res.redirect(returnTo('error', { reason: providerError.slice(0, 64), ...(item ? { item } : {}) }));
        return;
    }
    if (!code || !state) { res.redirect(returnTo('error', { reason: 'missing_code_or_state' })); return; }

    const since = releaseClock.now(); // 첫 조회 전 — 토큰을 바꾸는 동안 사용자가 해제하면 다시 연결하지 않는다
    const record = await consumeMcpOAuthState(state);
    if (!record) { res.redirect(returnTo('error', { reason: 'state_expired' })); return; }
    // 🔒 state 를 만든 사용자만 콜백을 완료할 수 있다
    if (record.userId !== String(req.user?.id ?? '')) { res.redirect(returnTo('error', { reason: 'state_user_mismatch' })); return; }

    const repo = new McpCatalogRepository(getUnifiedDatabase().getPool());
    const server = await repo.getServerById(record.serverId);
    if (!server?.url) { res.redirect(returnTo('error', { reason: 'server_not_found', item: record.serverId })); return; }

    try {
        const provider = new McpOAuthProvider({ serverId: server.id, userId: record.userId });
        const scope = await provider.requestedScope();
        const result = await auth(provider, { serverUrl: server.url, authorizationCode: code, iss, fetchFn: createPinnedFetch(), ...(scope ? { scope } : {}) });
        if (result !== 'AUTHORIZED') throw new Error(`unexpected auth result: ${result}`);
        await provider.invalidateCredentials('verifier');
        logger.info(`OAuth 완료 s=${server.id} u=${record.userId}`);

        // 토큰이 생겼으니 곧바로 연결해 본다 — 실패해도 로그인 자체는 성공이라 리디렉트는 ok
        const supervisor = getLifecycleSupervisor();
        if (supervisor) {
            await supervisor.resetUserServer(record.userId, server.id, since).then((own) => supervisor.spawnUserServer(record.userId, server.id, own)).catch((e: unknown) =>
                logger.warn(`OAuth 후 재연결 실패 s=${server.id}: ${classifyConnectError(e).message}`));
        }
        res.redirect(returnTo('ok', { item: server.id, server: server.name }));
    } catch (e) {
        const c = classifyConnectError(e);
        logger.warn(`OAuth 토큰 교환 실패 s=${server.id} u=${record.userId} [${c.code}] ${c.message}`);
        res.redirect(returnTo('error', { reason: e instanceof IssuerMismatchError ? 'issuer_mismatch' : 'token_exchange_failed', item: server.id, server: server.name }));
    }
}));

/** 로그아웃 — 토큰·동적 등록을 지우고 살아있는 연결을 정리한다 */
mcpOAuthRouter.delete('/servers/:id/oauth', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const target = await loadOAuthTarget(req, res);
    if (!target) return;
    await new McpOAuthRepository(getUnifiedDatabase().getPool()).clearAll(target.server.id, target.ownerId);
    const supervisor = getLifecycleSupervisor();
    if (supervisor) await supervisor.killUserServer(target.ownerId, target.server.id).catch(() => { /* 없으면 무시 */ });
    res.json(success({ id: target.server.id, loggedOut: true }));
}));
