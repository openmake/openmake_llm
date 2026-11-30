/**
 * @module controllers/user-extensions
 * @description 설치된 확장 조회·업데이트 확인·제거와 큐레이션 카탈로그 관리. 설치는 `/api/install`(routes/install.routes)이 한다.
 *
 * Endpoints (모두 requireAuth):
 *   GET    /api/users/me/extensions                     — 본인 active 설치 목록
 *   GET    /api/users/me/extensions/:id                 — 상세 (구성요소 현재 상태 포함, 본인 소유)
 *   POST   /api/users/me/extensions/:id/update-check    — 원본에 새 판이 있는지 확인
 *   DELETE /api/users/me/extensions/:id                 — 제거 (구성요소 archive + soft remove, 소유자 한정)
 *
 * Admin (requireAdmin — 큐레이션 카탈로그 관리):
 *   GET    /api/users/me/extensions/catalog/admin       — 전체 소스 목록 (disabled 포함)
 *   POST   /api/users/me/extensions/catalog             — 소스 등록 + 스냅샷 동기화
 *   POST   /api/users/me/extensions/catalog/:id/sync    — 스냅샷 재동기화 (응답에 sync_status·last_sync_error, M4)
 *   PUT    /api/users/me/extensions/catalog/:id/credential — 원본 접근 토큰 저장·삭제 (write-only, 암호화 — M4)
 *   PATCH  /api/users/me/extensions/catalog/:id         — 하위 경로(source_subpath)·이름 설치 별칭(alias)·정적 색인 주소(index_url) 지정 (M4·M5·M6)
 *   DELETE /api/users/me/extensions/catalog/:id         — 소스 삭제
 *   GET|POST /api/users/me/extensions/org-owned · POST …/org-owned/:id/update · DELETE …/org-owned/:id
 *                                                      — 조직 소유 설치(P8, EXTENSION_ORG_OWNED_INSTALL_ENABLED — OFF 면 종전 라우트로)
 *
 * 공유·갤러리(`GET /gallery`·`POST /gallery/:id/plan`·`PATCH /:id/visibility`)와 게시(`/api/marketplace`)는
 * 큐레이션 add-on 의 라우트다(§8-2) — 앱이 add-on 라우트를 이 라우터보다 먼저 마운트하므로 `/gallery` 가 `/:id` 에 잡히지 않는다.
 * 저장소·원본 정책·카탈로그 관리·설치 엔진은 Base 에 남는다(add-on 을 꺼도 정책이 강제돼야 한다).
 *
 * ⚠️ 라우트 등록 순서: '/catalog*' 가 '/:id' 보다 먼저여야 한다 (Express 순차 매칭).
 *
 * @see data/repositories/user-extension-repository
 * @see data/repositories/extension-catalog-repository
 */
import { Router } from 'express';
import { isAdminRole } from '../data/user-manager';
import { z } from 'zod';
import { requireAuth, requireAdmin } from '../auth/middleware';
import { validate } from '../middlewares/validation';
import { getPool } from '../data/models/unified-database';
import { UserExtensionRepository } from '../data/repositories/user-extension-repository';
import { ExtensionCatalogRepository, toPublicCatalogSource } from '../data/repositories/extension-catalog-repository';
import { catalogSourceReader } from '../services/extensions/catalog-source';
import { syncCatalogSource } from '../services/extensions/catalog-sync';
import { EXTENSION_CATALOG_SYNC_LIMITS, normalizeCatalogSubpath } from '../config/extension-catalog-sync';
import { CATALOG_INDEX_LIMITS, normalizeCatalogIndexUrl } from '../config/extension-catalog-index';
import { encryptToken } from '../utils/token-crypto';
import { NAMED_INSTALL_LIMITS, isValidMarketplaceAlias } from '../config/extension-named-install';
import { registerOrgOwnedRoutes } from './user-extensions-org-owned.routes';
import { applyDefaultCatalogAlias } from '../services/extensions/catalog-alias';
import { createLogger } from '../utils/logger';
import { asyncHandler } from '../utils/error-handler';
import { removeExtension } from '../install/remove';
import { InstallService } from '../install/service';
import { requestUserId, toPublicExtension } from '../services/extensions/public-view';
import { success, internalError, unauthorized, notFound, badRequest, conflict, error as apiError } from '../utils/api-response';
import { decideExtensionRemoval, installedDeploymentInfo, recordExtensionRemoval } from '../services/extensions/org-deployment';
import { ExtensionSourceBlockedError } from '../errors/extension-source-blocked.error';

const updateCheckSchema = z.object({
    // private repo 접근/rate limit 우회용 (요청 한정 — DB 미저장)
    accessToken: z.string().max(200).optional(),
});

const catalogSyncSchema = z.object({
    // 비공개 원본 재동기화용 token (요청 한정 — DB 미저장)
    accessToken: z.string().max(200).optional(),
});

const catalogRegisterSchema = z.object({
    url: z.string().min(3).max(500),
    accessToken: z.string().max(200).optional(),
    // 저장소 안 카탈로그 루트(M4) — 생략 = 저장소 루트(종전)
    sourceSubpath: z.string().max(EXTENSION_CATALOG_SYNC_LIMITS.SUBPATH_MAX_CHARS).nullable().optional(),
});

/** 원본 접근 토큰 — null 이면 삭제. 응답에 값을 돌려주지 않는다(write-only) */
const catalogCredentialSchema = z.object({
    token: z.string().min(1).max(EXTENSION_CATALOG_SYNC_LIMITS.CREDENTIAL_MAX_CHARS).nullable(),
});

/** 원본 설정 — 보낸 필드만 바꾼다(하위 경로 M4 · 정적 색인 주소 M6). null = 지움 */
const catalogPatchSchema = z.object({
    sourceSubpath: z.string().max(EXTENSION_CATALOG_SYNC_LIMITS.SUBPATH_MAX_CHARS).nullable().optional(),
    // 이름 설치 별칭(M5) — null 이면 지워 스냅샷 name 을 쓴다
    alias: z.string().max(NAMED_INSTALL_LIMITS.NAME_MAX_CHARS).nullable().optional(),
    // 정적 색인 주소(M6) — null 이면 색인 미사용(종전 동기화)
    indexUrl: z.string().max(CATALOG_INDEX_LIMITS.URL_MAX_CHARS).nullable().optional(),
}).refine((b) => b.sourceSubpath !== undefined || b.alias !== undefined || b.indexUrl !== undefined, '변경할 항목이 없습니다');

const log = createLogger('UserExtensionsController');

/** 원본 정책 거절(403 EXTENSION_SOURCE_BLOCKED)은 기존 400 변환을 타지 않고 전역 errorHandler 로 넘긴다 */
function rethrowPolicyError(err: unknown): void {
    if (err instanceof ExtensionSourceBlockedError) throw err;
}

const getUserId = requestUserId;
const toPublic = toPublicExtension;

export function createUserExtensionsController(): Router {
    const router = Router();

    router.get('/', requireAuth, async (req, res) => {
        const userId = getUserId(req);
        if (!userId) { res.status(401).json(unauthorized()); return; }
        try {
            const repo = new UserExtensionRepository(getPool());
            const rows = await repo.listActiveForUser(userId);
            // 조직 배포 모드(§8-1, opt-in) — 배포로 설치된 행에만 org_deployment 를 싣는다. 꺼져 있으면 null(응답 종전 그대로)
            const deployment = await installedDeploymentInfo(userId, isAdminRole(req.user?.role));
            res.json(success({
                extensions: deployment
                    ? rows.map((r) => { const d = deployment.get(r.id); return d ? { ...toPublic(r), org_deployment: d } : toPublic(r); })
                    : rows.map(toPublic),
            }));
        } catch (err) {
            log.error('list 실패:', err);
            res.status(500).json(internalError('확장 목록 조회 실패'));
        }
    });

    // ── admin 큐레이션 카탈로그 (⚠️ '/:id' 보다 먼저 등록) ─────────────────────

    router.get('/catalog/admin', requireAuth, requireAdmin, async (_req, res) => {
        try {
            const repo = new ExtensionCatalogRepository(getPool());
            // 원본 토큰 암호문은 싣지 않는다 — 저장 여부(has_credential)만 (write-only)
            res.json(success({ sources: (await repo.listAll()).map(toPublicCatalogSource) }));
        } catch (err) {
            log.error('catalog admin list 실패:', err);
            res.status(500).json(internalError('카탈로그 목록 조회 실패'));
        }
    });

    router.post('/catalog', requireAuth, requireAdmin, validate(catalogRegisterSchema), async (req, res) => {
        const userId = getUserId(req);
        if (!userId) { res.status(401).json(unauthorized()); return; }
        try {
            const body = req.body as z.infer<typeof catalogRegisterSchema>;
            const repo = new ExtensionCatalogRepository(getPool());
            const dup = await repo.findByUrl(body.url.trim());
            if (dup) { res.status(400).json(badRequest(`이미 등록된 소스입니다 (${dup.id})`)); return; }

            let subpath: string | null;
            try { subpath = normalizeCatalogSubpath(body.sourceSubpath); } catch (e) {
                res.status(400).json(badRequest(e instanceof Error ? e.message : String(e))); return;
            }
            const service = catalogSourceReader();
            const snapshot = await service.fetchCatalogSnapshot(body.url.trim(), body.accessToken, { userId, action: 'catalog-register' }, subpath);
            const inserted = await repo.insert({
                url: body.url.trim(),
                name: snapshot.name,
                description: snapshot.description,
                plugins: snapshot.plugins,
                addedBy: userId,
            });
            const withSubpath = subpath ? (await repo.setSubpath(inserted.id, subpath)) ?? inserted : inserted;
            // 이름 설치 별칭 기본값 = 스냅샷 name (규칙에 맞고 다른 원본이 안 쓸 때만 — 충돌이면 비워 두고 관리자가 지정)
            const row = await applyDefaultCatalogAlias(repo, withSubpath);
            log.info(`카탈로그 소스 등록: ${row.id} "${row.name}" (${row.plugins.length} plugins, by=${userId})`);
            res.json(success({ source: toPublicCatalogSource(row) }));
            // 설명 한국어 번역 — 응답 후 백그라운드 (LLM 배치가 CF 100s 상한을 넘을 수 있어 동기 금지, fail-open)
            void service.translateCatalogSnapshot(snapshot)
                .then(() => repo.updateSnapshot(row.id, snapshot))
                .catch((e) => log.warn(`catalog 번역 실패 (등록은 완료): ${e instanceof Error ? e.message : String(e)}`));
        } catch (err) {
            rethrowPolicyError(err);
            const msg = err instanceof Error ? err.message : String(err);
            log.warn(`catalog 등록 실패: ${msg}`);
            res.status(400).json(badRequest(`카탈로그 등록 실패: ${msg}`));
        }
    });

    router.post('/catalog/:id/sync', requireAuth, requireAdmin, validate(catalogSyncSchema), async (req, res) => {
        try {
            const repo = new ExtensionCatalogRepository(getPool());
            const row = await repo.getById(req.params.id);
            if (!row) { res.status(404).json(notFound('카탈로그 소스 없음')); return; }
            const service = catalogSourceReader();
            // accessToken(요청 한정) > 저장된 원본 토큰(M4) — GitHub API 무인증 rate limit(60/hr) 회피 (2026-08-16 실측)
            const body = req.body as z.infer<typeof catalogSyncSchema>;
            // 결과(sync_status·last_sync_error·last_sync_attempt_at)는 syncCatalogSource 가 기록한다 — 실패도 기록 후 다시 던진다
            const { row: updated, snapshot } = await syncCatalogSource({ repo, service }, row, {
                accessToken: body.accessToken, userId: getUserId(req) ?? undefined,
            });
            log.info(`카탈로그 동기화: ${row.id} (${snapshot.plugins.length} plugins)`);
            res.json(success({ source: updated ? toPublicCatalogSource(updated) : null }));
            // 설명 한국어 번역 — 응답 후 백그라운드 (CF 100s 상한 회피, fail-open)
            void service.translateCatalogSnapshot(snapshot, row.plugins)
                .then(() => repo.updateSnapshot(row.id, snapshot))
                .catch((e) => log.warn(`catalog 번역 실패 (동기화는 완료): ${e instanceof Error ? e.message : String(e)}`));
        } catch (err) {
            rethrowPolicyError(err);
            const msg = err instanceof Error ? err.message : String(err);
            log.warn(`catalog 동기화 실패: ${msg}`);
            res.status(400).json(badRequest(`카탈로그 동기화 실패: ${msg}`));
        }
    });

    // 원본 접근 토큰 — 암호화 저장(write-only). 응답·로그에 값을 남기지 않는다 (M4)
    router.put('/catalog/:id/credential', requireAuth, requireAdmin, validate(catalogCredentialSchema), async (req, res) => {
        try {
            const body = req.body as z.infer<typeof catalogCredentialSchema>;
            const repo = new ExtensionCatalogRepository(getPool());
            const ok = await repo.setCredential(req.params.id, body.token ? encryptToken(body.token) : null);
            if (!ok) { res.status(404).json(notFound('카탈로그 소스 없음')); return; }
            log.info(`카탈로그 원본 토큰 ${body.token ? '저장' : '삭제'}: ${req.params.id} (by=${getUserId(req)})`);
            res.json(success({ id: req.params.id, has_credential: !!body.token }));
        } catch (err) {
            log.error('catalog credential 실패:', err instanceof Error ? err.message : 'unknown');
            res.status(500).json(internalError('원본 토큰 저장 실패'));
        }
    });

    // 하위 경로(M4)·정적 색인 주소(M6) 지정 — 다음 동기화부터 반영된다
    router.patch('/catalog/:id', requireAuth, requireAdmin, validate(catalogPatchSchema), async (req, res) => {
        try {
            const body = req.body as z.infer<typeof catalogPatchSchema>;
            // 형식 검사는 쓰기 전에 모두 — 하나라도 틀리면 아무것도 바꾸지 않는다
            let indexUrl: string | null | undefined;
            try {
                if (body.indexUrl !== undefined) indexUrl = normalizeCatalogIndexUrl(body.indexUrl);
            } catch (e) {
                res.status(400).json(badRequest(e instanceof Error ? e.message : String(e))); return;
            }
            const repo = new ExtensionCatalogRepository(getPool());
            let row = await repo.getById(req.params.id);
            if (!row) { res.status(404).json(notFound('카탈로그 소스 없음')); return; }
            if (body.sourceSubpath !== undefined) {
                let subpath: string | null;
                try { subpath = normalizeCatalogSubpath(body.sourceSubpath); } catch (e) {
                    res.status(400).json(badRequest(e instanceof Error ? e.message : String(e))); return;
                }
                row = (await repo.setSubpath(row.id, subpath)) ?? row;
                log.info(`카탈로그 하위 경로: ${row.id} → ${subpath ?? '(루트)'}`);
            }
            if (body.alias !== undefined) {
                const alias = body.alias?.trim() || null;
                if (alias && !isValidMarketplaceAlias(alias)) {
                    res.status(400).json(badRequest(`INVALID_CATALOG_ALIAS: "${alias}" — 영문·숫자·. _ -, 영문·숫자로 시작, .. 금지, 예약어(internal·builtin·local) 불가`));
                    return;
                }
                const r = await repo.setAlias(row.id, alias);
                if (r.conflict) { res.status(409).json(conflict(`별칭 "${alias}" 는 다른 카탈로그가 쓰고 있습니다`)); return; }
                row = r.row ?? row;
                log.info(`카탈로그 별칭: ${row.id} → ${alias ?? '(스냅샷 name)'}`);
            }
            if (indexUrl !== undefined) {
                row = (await repo.setIndexUrl(row.id, indexUrl)) ?? row;
                log.info(`카탈로그 정적 색인: ${row.id} → ${indexUrl ? 'set' : '(미사용)'}`);
            }
            res.json(success({ source: toPublicCatalogSource(row) }));
        } catch (err) {
            log.error('catalog patch 실패:', err);
            res.status(500).json(internalError('카탈로그 설정 변경 실패'));
        }
    });

    router.delete('/catalog/:id', requireAuth, requireAdmin, async (req, res) => {
        try {
            const repo = new ExtensionCatalogRepository(getPool());
            const ok = await repo.remove(req.params.id);
            if (!ok) { res.status(404).json(notFound('카탈로그 소스 없음')); return; }
            log.info(`카탈로그 소스 삭제: ${req.params.id}`);
            res.json(success({ removed: true }));
        } catch (err) {
            log.error('catalog 삭제 실패:', err);
            res.status(500).json(internalError('카탈로그 삭제 실패'));
        }
    });

    // 조직 소유 설치(P8, opt-in EXTENSION_ORG_OWNED_INSTALL_ENABLED) — OFF 면 next('route') 로 종전 라우트에 넘긴다
    registerOrgOwnedRoutes(router, { getUserId });

    router.get('/:id', requireAuth, async (req, res) => {
        const userId = getUserId(req);
        if (!userId) { res.status(401).json(unauthorized()); return; }
        try {
            const repo = new UserExtensionRepository(getPool());
            const row = await repo.getByIdForUser(req.params.id, userId, false);
            if (!row) { res.status(404).json(notFound('확장 없음')); return; }
            const components = await repo.listComponents(row.id);
            res.json(success({ extension: toPublic(row), components }));
        } catch (err) {
            log.error('get 실패:', err);
            res.status(500).json(internalError('확장 조회 실패'));
        }
    });

    router.post('/:id/update-check', requireAuth, validate(updateCheckSchema), asyncHandler(async (req, res) => {
        const userId = getUserId(req);
        if (!userId) { res.status(401).json(unauthorized()); return; }
        const body = req.body as z.infer<typeof updateCheckSchema>;
        res.json(success(await new InstallService().checkUpdate(String(req.params.id), { userId, isAdmin: isAdminRole(req.user?.role) }, body.accessToken)));
    }));

    router.delete('/:id', requireAuth, async (req, res) => {
        const userId = getUserId(req);
        if (!userId) { res.status(401).json(unauthorized()); return; }
        try {
            // 조직 배포 모드(§8-1, opt-in) — required 설치본은 일반 멤버가 지울 수 없다. 꺼져 있으면 언제나 허용(종전)
            const decision = await decideExtensionRemoval(req.params.id, userId, isAdminRole(req.user?.role));
            if (!decision.allowed) {
                res.status(403).json(apiError('EXTENSION_REQUIRED', '조직이 필수로 배포한 확장은 지울 수 없습니다. 조직 관리자에게 문의하세요.'));
                return;
            }
            const removed = await removeExtension(getPool(), req.params.id, userId);
            if (!removed) { res.status(404).json(notFound('확장 없음 또는 이미 제거됨')); return; }
            // 배포로 설치된 항목 — 지운 기록을 남겨 default_on 이 다시 설치하지 않게 한다(실패해도 제거는 유지)
            if (decision.link) {
                await recordExtensionRemoval(decision.link).catch((e) => log.warn(`배포 제거 기록 실패 (제거는 완료): ${e instanceof Error ? e.message : String(e)}`));
            }
            res.json(success({ extension: toPublic(removed) }));
        } catch (err) {
            log.error('remove 실패:', err);
            res.status(500).json(internalError('확장 제거 실패'));
        }
    });

    return router;
}
