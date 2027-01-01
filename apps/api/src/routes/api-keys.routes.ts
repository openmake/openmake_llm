/**
 * ============================================================
 * API Keys Routes - API Key 관리 라우트
 * ============================================================
 *
 * 외부 개발자용 API Key의 발급, 조회, 수정, 삭제, 순환(rotate) 및
 * 사용량 조회를 담당하는 REST API입니다.
 * 사용자당 단일 상한(apiKeyMaxPerUser)으로 키 발급 수량을 제한하며,
 * 평문 키는 생성/순환 응답과 재인증을 거친 확인(reveal) 응답에만 실립니다.
 *
 * @module routes/api-keys.routes
 * @description
 * 이 라우터는 두 경로에 마운트됩니다:
 *   - /api/api-keys       — JWT 인증 (requireAuth, 브라우저 유저)
 *   - /api/v1/api-keys    — API Key 인증 (requireApiKey via v1 router)
 *
 * - POST   /api-keys              - 새 API Key 생성 (인증, Zod 검증)
 * - GET    /api-keys              - 사용자의 API Key 목록 (인증)
 * - GET    /api-keys/:id          - 단일 API Key 상세 (인증)
 * - PATCH  /api-keys/:id          - API Key 수정 (인증, Zod 검증)
 * - DELETE /api-keys/:id          - API Key 삭제 (인증)
 * - POST   /api-keys/:id/rotate   - API Key 순환 (인증)
 * - POST   /api-keys/:id/reveal   - 발급한 키 값 다시 확인 (로그인 세션만 + 재인증)
 * - GET    /api-keys/:id/usage    - API Key 사용량 조회 (인증)
 *
 * @requires requireAuth - JWT 인증 미들웨어
 * @requires validate - Zod 스키마 검증 미들웨어
 * @requires ApiKeyService - API Key 라이프사이클 서비스
 */

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { validate } from '../middlewares/validation';
import { asyncHandler, AppError } from '../utils/error-handler';
import { because, success, notFound, badRequest, unauthorized, rateLimited } from '../utils/api-response';
import { getApiKeyService, ApiKeyError } from '../services/ApiKeyService';
import { revealApiKey } from '../services/api-key-reveal';
import { extractApiKey } from '../middlewares/api-key-auth';
import { createAdvancedRateLimiter, getRequestIP } from '../middlewares/rate-limiters';
import { ALLOWED_API_KEY_SCOPES } from '../config/api-key-scopes';
import { PAGINATION } from '../config/http-data-limits';
import { RL_API_KEY_REVEAL } from '../config/rate-limits';
import { REMOTE_RELAY } from '../config/remote-relay';

/**
 * 발급/수정 시 허용 스코프 화이트리스트 검증 — 미지 스코프(오타·권한 오해)를 거부.
 * 빈 목록도 거부한다 — 스코프가 빈 키는 어디에도 닿지 못해(apiKeyHasScope) 쓸 수 없는 키가 된다.
 * 생략도 받지 않는다(발급) — 빠뜨린 요청에 전체 권한 키를 주지 않게, 전체 권한은 `["*"]` 로 적어야 한다.
 */
const scopesSchema = z.array(z.string().refine((s) => ALLOWED_API_KEY_SCOPES.has(s), {
    message: `허용되지 않은 스코프입니다 (${[...ALLOWED_API_KEY_SCOPES].join(', ')} 중 선택)`,
}), {
    error: ({ input }) => (input === undefined ? `스코프를 정하세요 (${[...ALLOWED_API_KEY_SCOPES].join(', ')} 중 선택, 전체 권한은 ["*"])` : undefined),
}).min(1, '스코프를 하나 이상 고르세요');

const router = Router();

// ===== Validation Schemas =====

/**
 * API Key 생성 요청 Zod 스키마
 * @property {string} name - 키 이름 (1~100자, 필수)
 * @property {string} [description] - 키 설명 (최대 500자)
 * @property {string[]} scopes - 접근 범위 목록 (필수, 전체 권한은 ["*"])
 * @property {string[]} [allowed_models] - 허용 모델 목록
 * @property {string} [expires_at] - 만료 일시 (ISO 8601 datetime)
 */
const createApiKeySchema = z.object({
    name: z.string().min(1).max(100),
    description: z.string().max(500).optional(),
    scopes: scopesSchema,
    allowed_models: z.array(z.string()).optional(),
    expires_at: z.string().datetime().optional(),
});

/**
 * API Key 수정 요청 Zod 스키마
 * @property {string} [name] - 키 이름 (1~100자)
 * @property {string} [description] - 키 설명 (최대 500자)
 * @property {string[]} [scopes] - 접근 범위 목록
 * @property {string[]} [allowed_models] - 허용 모델 목록
 * @property {boolean} [is_active] - 활성화 상태
 * @property {string|null} [expires_at] - 만료 일시 (null = 무기한)
 */
const updateApiKeySchema = z.object({
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(500).optional(),
    scopes: scopesSchema.optional(),
    allowed_models: z.array(z.string()).optional(),
    is_active: z.boolean().optional(),
    expires_at: z.string().datetime().nullable().optional(),
});

/** 키 값 확인 요청 — 비밀번호는 OAuth 로 방금 로그인했으면 생략할 수 있다(auth/reauth). */
const revealApiKeySchema = z.object({
    password: z.string().min(1).optional(),
});

// ===== Helper =====

/**
 * 요청 객체에서 인증된 사용자 ID를 추출합니다.
 * JWT 페이로드의 userId 또는 id 필드를 확인합니다.
 * @param req - Express 요청 객체
 * @returns 사용자 ID 문자열 또는 null
 */
function getUserId(req: Request): string | null {
    if (req.user && 'userId' in req.user) {
        return req.user.userId;
    }
    if (req.user && 'id' in req.user) {
        return String(req.user.id);
    }
    return null;
}

// ===== Routes =====

/**
 * POST /api-keys — 새 API Key 생성
 */
router.post('/',
    requireAuth,
    validate(createApiKeySchema),
    asyncHandler(async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('User ID not found.'));
            return;
        }

        const service = getApiKeyService();

        try {
            const result = await service.createKey({
                userId,
                name: req.body.name,
                description: req.body.description,
                scopes: req.body.scopes,
                allowedModels: req.body.allowed_models,
                expiresAt: req.body.expires_at,
            });

            // 평문 키 — 이후에는 reveal 로만 다시 볼 수 있다
            const baseUrl = `${req.protocol}://${req.get('host')}`;
            res.status(201).json(success({
                key: result.plainKey,
                api_key: result.apiKey,
                quick_start: {
                    curl: `curl -X POST ${baseUrl}/api/v1/chat \\\n  -H "Content-Type: application/json" \\\n  -H "X-API-Key: ${result.plainKey}" \\\n  -d '{"message": "Hello!", "model": "openmake_llm"}'`,
                    models_url: `${baseUrl}/api/v1/models`,
                    docs_url: `${baseUrl}/developer`,
                },
            }));
        } catch (err) {
            if (err instanceof ApiKeyError && err.code === 'KEY_LIMIT_EXCEEDED') {
                res.status(429).json(rateLimited(err.message, because('API_KEY_LIMIT')));
                return;
            }
            throw err;
        }
    })
);

/**
 * GET /api-keys — 사용자의 API Key 목록
 */
router.get('/',
    requireAuth,
    asyncHandler(async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('User ID not found.'));
            return;
        }

        const service = getApiKeyService();
        const includeInactive = req.query.include_inactive === 'true';
        const limit = parseInt(req.query.limit as string, 10) || PAGINATION.DEFAULT_LIMIT;
        const offset = parseInt(req.query.offset as string, 10) || PAGINATION.DEFAULT_OFFSET;

        const keys = await service.listKeys(userId, { includeInactive, limit, offset });

        // 화면이 폰에서 보기 안내를 낼지 정한다 — 중계가 켜진 서버에서 로그인한 화면에만. 그 밖에는 응답이 그대로다
        const remoteView = REMOTE_RELAY.ENABLED && req.authMethod !== 'api-key';
        res.json(success({ api_keys: keys, count: keys.length, ...(remoteView && { remote_view: true }) }));
    })
);

/**
 * GET /api-keys/:id — 단일 API Key 상세
 */
router.get('/:id',
    requireAuth,
    asyncHandler(async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('User ID not found.'));
            return;
        }

        const service = getApiKeyService();
        const key = await service.getKey(req.params.id, userId);

        if (!key) {
            res.status(404).json(notFound('API Key'));
            return;
        }

        res.json(success({ api_key: key }));
    })
);

/**
 * PATCH /api-keys/:id — API Key 수정
 */
router.patch('/:id',
    requireAuth,
    validate(updateApiKeySchema),
    asyncHandler(async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('User ID not found.'));
            return;
        }

        const service = getApiKeyService();
        const updated = await service.updateKey(req.params.id, userId, {
            name: req.body.name,
            description: req.body.description,
            scopes: req.body.scopes,
            allowedModels: req.body.allowed_models,
            isActive: req.body.is_active,
            expiresAt: req.body.expires_at,
        });

        if (!updated) {
            res.status(404).json(notFound('API Key'));
            return;
        }

        res.json(success({ api_key: updated }));
    })
);

/**
 * DELETE /api-keys/:id — API Key 삭제
 */
router.delete('/:id',
    requireAuth,
    asyncHandler(async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('User ID not found.'));
            return;
        }

        const service = getApiKeyService();
        const deleted = await service.deleteKey(req.params.id, userId);

        if (!deleted) {
            res.status(404).json(notFound('API Key'));
            return;
        }

        res.json(success({ deleted: true }));
    })
);

/**
 * POST /api-keys/:id/rotate — API Key 순환
 */
router.post('/:id/rotate',
    requireAuth,
    asyncHandler(async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('User ID not found.'));
            return;
        }

        const service = getApiKeyService();

        try {
            const result = await service.rotateKey(req.params.id, userId);

            if (!result) {
                res.status(404).json(notFound('API Key'));
                return;
            }

            // 새 평문 키 반환
            res.json(success({
                key: result.plainKey,
                api_key: result.apiKey,
            }));
        } catch (err) {
            if (err instanceof ApiKeyError && err.code === 'KEY_INACTIVE') {
                res.status(400).json(badRequest(err.message));
                return;
            }
            throw err;
        }
    })
);

/**
 * 웹 로그인 세션(쿠키/JWT)만 통과 — API 키가 실린 요청은 세션이 함께 있어도 거절한다.
 * 키 하나가 새면 그 키로 다른 키의 값까지 읽히지 않게 한다(/api/v1/api-keys 마운트는 늘 여기서 걸린다).
 */
function rejectApiKeyAuth(req: Request, _res: Response, next: NextFunction): void {
    if (req.authMethod === 'api-key' || req.apiKeyId || extractApiKey(req)) {
        next(new AppError('API 키로는 키 값을 확인할 수 없습니다. 웹에서 로그인한 뒤 확인하세요.', 403, true, 'SESSION_REQUIRED'));
        return;
    }
    next();
}

function noStore(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('Cache-Control', 'no-store');
    next();
}

/** requireAuth 뒤에 둔다 — 로그인한 사용자 단위로 센다. */
const apiKeyRevealLimiter = createAdvancedRateLimiter({
    name: 'api-key-reveal',
    windowMs: RL_API_KEY_REVEAL.windowMs,
    ipLimit: RL_API_KEY_REVEAL.ipLimit,
    userLimit: RL_API_KEY_REVEAL.userLimit,
    apiKeyActor: false,
    message: '키 확인 요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
});

/**
 * POST /api-keys/:id/reveal — 발급한 키 값 다시 확인 (로그인 세션 + 재인증)
 */
router.post('/:id/reveal',
    noStore,
    rejectApiKeyAuth,
    requireAuth,
    apiKeyRevealLimiter,
    validate(revealApiKeySchema),
    asyncHandler(async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('User ID not found.'));
            return;
        }

        const key = await revealApiKey({
            keyId: req.params.id,
            userId,
            password: req.body.password,
            token: req.token,
            ipAddress: getRequestIP(req),
            userAgent: req.headers['user-agent'],
        });

        if (key === null) {
            res.status(404).json(notFound('API Key'));
            return;
        }

        res.json(success({ key }));
    })
);

/**
 * GET /api-keys/:id/usage — API Key 사용량 조회
 */
router.get('/:id/usage',
    requireAuth,
    asyncHandler(async (req: Request, res: Response) => {
        const userId = getUserId(req);
        if (!userId) {
            res.status(401).json(unauthorized('User ID not found.'));
            return;
        }

        const service = getApiKeyService();
        const stats = await service.getUsageStats(req.params.id, userId);

        if (!stats) {
            res.status(404).json(notFound('API Key'));
            return;
        }

        res.json(success({
            usage: {
                total_requests: stats.totalRequests,
                total_tokens: stats.totalTokens,
                last_used_at: stats.lastUsedAt,
            }
        }));
    })
);

export default router;
